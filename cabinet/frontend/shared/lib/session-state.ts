// What the cabinet knows about who is reading it, and what a change of that means for
// everything cached in the page. Pure: the store that moves it is `./session.ts`.

import type { SessionUser } from "@/shared/contracts/admin";

export type SessionState =
  /** The BFF has not answered yet, or its answer is being asked for again. */
  | { readonly status: "loading" }
  | { readonly status: "guest" }
  | { readonly status: "active"; readonly user: SessionUser; readonly permissions: readonly string[] }
  /** The BFF could not say (offline, 5xx). Not signed out: only a retry is on offer. */
  | { readonly status: "unavailable" }
  /** Signed in, but the seat is suspended, so invest-core refuses everything it asks. */
  | { readonly status: "forbidden"; readonly user: SessionUser };

/** The states the BFF itself can put the session in. */
export type SettledSession = Exclude<SessionState, { status: "loading" | "unavailable" }>;

export const LOADING: SessionState = Object.freeze({ status: "loading" });
export const UNAVAILABLE: SessionState = Object.freeze({ status: "unavailable" });
export const GUEST: SettledSession = Object.freeze({ status: "guest" });

export function sessionUser(session: SessionState): SessionUser | null {
  return session.status === "active" || session.status === "forbidden" ? session.user : null;
}

/** concierge's word for a suspended seat; any other status reads as active. */
const SUSPENDED = "disabled";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseUser(raw: unknown): SessionUser | null {
  if (!isRecord(raw)) return null;
  const { userId, email, emailVerified, username, status, role, isAdmin, roleIsBreakGlass } = raw;
  if (typeof userId !== "string" || userId === "" || typeof email !== "string" || typeof status !== "string" || typeof role !== "string") return null;
  return {
    userId,
    email,
    status,
    role,
    // A flag that is not exactly `true` grants nothing.
    emailVerified: emailVerified === true,
    isAdmin: isAdmin === true,
    roleIsBreakGlass: roleIsBreakGlass === true,
    ...(typeof username === "string" ? { username } : {}),
  };
}

/** The session endpoint's body (`routes/auth.rs::SessionInfo`), or null when it is not one. */
export function parseSession(body: unknown): SettledSession | null {
  if (!isRecord(body)) return null;
  if (body.authenticated === false) return GUEST;
  const user = body.authenticated === true ? parseUser(body.user) : null;
  if (!user || !Array.isArray(body.permissions)) return null;
  if (user.status === SUSPENDED) return { status: "forbidden", user };
  return { status: "active", user, permissions: body.permissions.filter((held): held is string => typeof held === "string") };
}

/**
 * Whose session this page last learned of: a user id, `null` for a guest, `undefined` while
 * it has learned nothing.
 */
export type KnownUser = string | null | undefined;

export interface SessionEffect {
  /** `adopt`: what is cached belongs to this user. `clear`: nothing cached may be shown. */
  caches: { kind: "adopt"; userId: string } | { kind: "clear" };
  /**
   * `refresh` drops the router's copies of server-rendered pages, which carry the reads made
   * for the previous session. `reload` also drops what module state and open forms hold: one
   * account must inherit nothing from another.
   */
  page: "keep" | "refresh" | "reload";
}

/** What a page does when its session becomes `state`, having belonged to `from`. */
export function sessionEffect(state: SessionState, from: KnownUser): SessionEffect {
  const user = sessionUser(state);
  if (user) {
    const switched = typeof from === "string" && from !== user.userId;
    return { caches: switched ? { kind: "clear" } : { kind: "adopt", userId: user.userId }, page: switched ? "reload" : from === null ? "refresh" : "keep" };
  }
  return { caches: { kind: "clear" }, page: state.status === "guest" && typeof from === "string" ? "refresh" : "keep" };
}
