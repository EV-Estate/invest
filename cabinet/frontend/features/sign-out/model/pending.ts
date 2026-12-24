// A sign-out that was asked for and is not confirmed yet, kept across a page load.
//
// The mark names the session to end by its CSRF token and its user, not a bare flag: whoever
// signs in next in this tab has another one, and must not be signed out by it. The token is no
// credential — any script of this origin can read its cookie, and the BFF takes it only beside
// that cookie.

const KEY = "ev.cabinet.sign-out-pending";

export interface PendingSignOut {
  token: string;
  userId: string | null;
}

export function rememberSignOut({ token, userId }: PendingSignOut): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify({ token, userId }));
  } catch {
    // Storage blocked: the request itself still goes out, it is only not repeated.
  }
}

export function forgetSignOut(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

export function pendingSignOut(): PendingSignOut | null {
  try {
    const kept: unknown = JSON.parse(window.sessionStorage.getItem(KEY) ?? "null");
    if (typeof kept !== "object" || kept === null || !("token" in kept) || typeof kept.token !== "string" || !("userId" in kept)) return null;
    return { token: kept.token, userId: typeof kept.userId === "string" ? kept.userId : null };
  } catch {
    return null;
  }
}
