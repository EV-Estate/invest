"use client";

import { platformSignOutHref } from "@evinvest/concierge";

import { forgetSignOut, pendingSignOut, rememberSignOut } from "@/features/sign-out/model/pending";
import { BASE_PATH, apiPath } from "@/shared/config/base-path";
import { parseApiError } from "@/shared/contracts";
import { csrfHeader, csrfToken, expectedUserHeader } from "@/shared/lib/csrf-client";
import { clearResources } from "@/shared/lib/resource";
import { currentUserId, expireSession, refreshSession, verifySession } from "@/shared/lib/session";

const ATTEMPTS = 2;

let failed = false;
const listeners = new Set<() => void>();

function setFailed(next: boolean): void {
  failed = next;
  for (const listener of listeners) listener();
}

/** Whether the last sign-out left the session alive. */
export const signOutFailed = (): boolean => failed;

export function onSignOutFailed(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

type LogOut = "done" | "failed" /** The session is another user's by now, and was left alone. */ | "someone-else";

async function logOut(token: string | null, userId: string | null): Promise<LogOut> {
  const headers = { accept: "application/json", ...csrfHeader(token), ...expectedUserHeader(userId) };
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const res = await fetch(apiPath("/api/auth/logout"), { method: "POST", headers, keepalive: true }).catch(() => null);
    if (res?.ok) return "done";
    if (res?.status === 409 && parseApiError(await res.json().catch(() => null)).code === "user_mismatch") return "someone-else";
  }
  return "failed";
}

/**
 * Ends the invest RP session, then sends the browser to concierge's confirm page, which
 * ends the evinvest.ltd session too — without that the silent RP login would sign the next
 * person at this browser straight back in. Every way out (the chip, its fallback, the
 * account page) comes here.
 *
 * The navigation is ours, not the element wrapper's (`platformSignOut={false}`): the wrapper
 * returns to the host's `/`, which is the landing on this host, while concierge takes a
 * `return_to` only when its path is byte for byte one of the `invest` scope's
 * `return_paths` — `/cabinet` is.
 *
 * The account element itself navigates to the confirm page right after its `signout` event,
 * so the page may unload before this POST returns: `keepalive` lets the request finish, and the
 * pending mark has the next page of this tab repeat one that failed unseen (`finishSignOut`).
 */
export async function signOut(): Promise<void> {
  const token = csrfToken();
  const userId = currentUserId();
  if (token !== null) rememberSignOut({ token, userId });
  clearResources();
  await end(token, userId);
}

let finishing: Promise<void> | null = null;

/**
 * Repeats a sign-out an earlier page of this tab could not confirm, if its session is still
 * here, and ends as that one would have. Callers that overlap share one run: the first POST
 * clears the CSRF cookie, and the BFF would refuse a second.
 */
export function finishSignOut(): Promise<void> {
  finishing ??= repeatPending().finally(() => {
    finishing = null;
  });
  return finishing;
}

async function repeatPending(): Promise<void> {
  const pending = pendingSignOut();
  if (pending === null) return;
  if (pending.token !== csrfToken()) {
    forgetSignOut();
    return;
  }
  await end(pending.token, pending.userId);
}

async function end(token: string | null, userId: string | null): Promise<void> {
  setFailed(false);
  const outcome = await logOut(token, userId);
  if (outcome === "someone-else") {
    // The page is A's and the session B's: B stays signed in, and the page becomes theirs.
    forgetSignOut();
    verifySession();
    return;
  }
  if (outcome === "done") {
    // After the POST, not before: the other tabs ask the BFF as soon as they hear of it.
    expireSession();
  } else {
    // Refused is also what a session that had already ended gets, so the BFF is asked.
    verifySession();
    if ((await refreshSession())?.status !== "guest") {
      setFailed(true);
      return;
    }
  }
  forgetSignOut();
  window.location.assign(platformSignOutHref(`${window.location.origin}${BASE_PATH}`));
}
