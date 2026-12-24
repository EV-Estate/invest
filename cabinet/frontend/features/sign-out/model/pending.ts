// A sign-out that was asked for and is not confirmed yet, kept across a page load.
//
// The mark is the CSRF token of the session to end, not a bare flag: whoever signs in next in
// this tab has another one, and must not be signed out by it. The token is no credential — any
// script of this origin can read its cookie, and the BFF takes it only beside that cookie.

const KEY = "ev.cabinet.sign-out-pending";

export function rememberSignOut(token: string): void {
  try {
    window.sessionStorage.setItem(KEY, token);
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

export function pendingSignOut(): string | null {
  try {
    return window.sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}
