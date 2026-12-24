"use client";

// The browser's view of the invest RP session: one store per page, and the one call that
// keeps the session alive.
//
// The session cookie is the invest BFF's (an RP session opened after concierge's
// `authorize` round trip); the BFF holds the short-lived tokens behind it and refreshes
// them when the session endpoint is read. A tab left idle still looks signed in to
// `proxy.ts` while its tokens have lapsed, so two callers keep the page working without a
// reload: the api client (heals a 401 in place) and the session keeper (reads this before the
// tokens lapse).
//
// React reads the store through `application/layout/session-provider.tsx`, which also acts
// on its changes; components use `useSession()`. Only code below React reads it directly.

import { apiPath } from "@/shared/config/base-path";
import { csrfToken } from "@/shared/lib/csrf-client";
import { openSessionChannel, type SessionChannel } from "@/shared/lib/session-channel";
import { GUEST, LOADING, UNAVAILABLE, parseSession, sessionUser, type KnownUser, type SessionState, type SettledSession } from "@/shared/lib/session-state";

const ENDPOINT = apiPath("/api/auth/session");

/// How long a confirmed session is presumed fresh. Under concierge's access TTL (300s
/// deployed) minus the refresh skew, so a page that reads on this cadence never has the
/// BFF present a lapsed token.
export const STALE_MS = 4 * 60_000;

/** `from` is whose session the page knew before this change. */
export type SessionListener = (state: SessionState, from: KnownUser) => void;

export interface SessionStoreOptions {
  /** One read of the BFF. `null` is "the answer is unknown"; it never rejects. */
  read: () => Promise<SettledSession | null>;
  channel?: SessionChannel | null;
  /** What tells the session cookie the browser holds now from another one. */
  cookie?: () => string | null;
  now?: () => number;
}

export interface SessionStore {
  current(): SessionState;
  /** Whose session this page last learned of; kept while the answer is asked for again. */
  known(): KnownUser;
  /** How many times the session was settled — a cheap "did it change under me". */
  generation(): number;
  subscribe(listener: SessionListener): () => void;
  /** The browser holds another session's cookie than the one the known user was read with. */
  cookieMoved(): boolean;
  /** Read the BFF now. Concurrent callers share one read. `null`: unknown, or overtaken. */
  refresh(): Promise<SettledSession | null>;
  /** Wait for the first answer, and read again once the last one is `STALE_MS` old. */
  ensureFresh(): Promise<void>;
  /** The BFF refused this session: a guest from here on. Repeated calls change nothing. */
  expire(): void;
  /** Stop trusting what the page knows and ask again. */
  verify(): void;
}

export function createSessionStore({ read, channel = null, cookie = () => null, now = Date.now }: SessionStoreOptions): SessionStore {
  let state: SessionState = LOADING;
  let known: KnownUser;
  let settledWith: string | null = null;
  let generation = 0;
  let inflight: Promise<SettledSession | null> | null = null;
  /// Moves when the session is settled by something other than a read, so that a read which
  /// started before a sign-out cannot bring the session back.
  let epoch = 0;
  /// Stamped on every ATTEMPT, not only on the successful ones, so an unreachable endpoint —
  /// local dev may run without a BFF — is retried on the slow cadence, not before every request.
  let attemptedAt = 0;
  const listeners = new Set<SessionListener>();

  function move(next: SessionState, from: KnownUser): void {
    // The keeper's reads mostly answer what is already known; telling React would re-render
    // the whole frame for nothing.
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const listener of listeners) listener(next, from);
  }

  function settle(next: SettledSession, announce: boolean): void {
    const from = known;
    const userId = sessionUser(next)?.userId ?? null;
    known = userId;
    generation += 1;
    attemptedAt = now();
    move(next, from);
    if (announce && from !== userId) channel?.post(userId);
  }

  function refresh(announce = true): Promise<SettledSession | null> {
    if (inflight) return inflight;
    const started = epoch;
    // Taken before the read: a cookie replaced while it runs must count as moved.
    const seen = cookie();
    attemptedAt = now();
    const run = read()
      .then((answer) => {
        if (started !== epoch) return null;
        // A blip never signs anyone out: a page that already has a session keeps it.
        if (answer === null) {
          if (state.status === "loading") move(UNAVAILABLE, known);
          return null;
        }
        settledWith = seen;
        settle(answer, announce);
        return answer;
      })
      .finally(() => {
        if (inflight === run) inflight = null;
      });
    inflight = run;
    return run;
  }

  /** Forget the read in flight: it started before what is happening now. */
  function overtake(): void {
    epoch += 1;
    inflight = null;
  }

  function verify(announce: boolean): void {
    overtake();
    move(LOADING, known);
    void refresh(announce);
  }

  channel?.listen((userId) => {
    if (userId === known && state.status !== "loading" && state.status !== "unavailable") return;
    // Not announced: the tab that spoke knows already, and two tabs must not answer each other.
    verify(false);
  });

  return {
    current: () => state,
    known: () => known,
    generation: () => generation,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    cookieMoved: () => typeof known === "string" && cookie() !== settledWith,
    refresh: () => refresh(),
    async ensureFresh() {
      if (state.status === "loading" && inflight) await inflight;
      else if (now() - attemptedAt >= STALE_MS) await refresh();
    },
    expire() {
      if (state.status === "guest") return;
      overtake();
      settle(GUEST, true);
    },
    verify: () => verify(true),
  };
}

async function readBff(): Promise<SettledSession | null> {
  try {
    const res = await fetch(ENDPOINT, { headers: { accept: "application/json" }, cache: "no-store" });
    // A 5xx means the session's fate is unknown (the BFF keeps the session on a store blip
    // rather than signing anyone out) — report unknown, never signed-out.
    return res.ok ? parseSession(await res.json()) : null;
  } catch {
    return null;
  }
}

const store = createSessionStore({ read: readBff, channel: openSessionChannel(), cookie: csrfToken });

export const currentSession = store.current;
export const onSessionChange = store.subscribe;
export const sessionGeneration = store.generation;
export const sessionCookieMoved = store.cookieMoved;
export const refreshSession = store.refresh;
export const refreshIfStale = store.ensureFresh;
export const expireSession = store.expire;
export const verifySession = store.verify;

/** The signed-in user's id, or `null` for a guest and while nobody is known. */
export const currentUserId = (): string | null => store.known() ?? null;
