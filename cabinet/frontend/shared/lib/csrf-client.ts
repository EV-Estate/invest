// Browser-side CSRF double-submit helper: read the readable `invest_csrf` cookie the
// invest BFF mints and build the header for mutating BFF requests. Standalone (no server
// imports, so no `COOKIES` and its config) so every slice can depend on it.

const CSRF_HEADER = "x-ev-csrf";

function readCookie(name: string): string | null {
  const prefix = `${name}=`;
  const found = document.cookie.split("; ").find((entry) => entry.startsWith(prefix));
  if (!found) return null;
  try {
    return decodeURIComponent(found.slice(prefix.length));
  } catch {
    // A malformed `%` sequence (a cookie another app on the parent domain wrote) would throw
    // out of every mutating request; no token is the failure the server already answers.
    return null;
  }
}

/**
 * The CSRF token of the session this browser holds now. The BFF mints one per session, and
 * unlike the session cookie it is readable, so it also tells one session from another.
 */
export function csrfToken(): string | null {
  // Prefer the `__Host-` (host-locked) cookie so a subdomain-injected plain
  // `invest_csrf` can't shadow it; fall back to the dev (unprefixed) name.
  return readCookie("__Host-invest_csrf") ?? readCookie("invest_csrf");
}

/**
 * Who the page acts for, so that the BFF refuses a mutation (409 `user_mismatch`) when the
 * session is someone else's by now. Left out for an unknown user: a value that is no user id
 * counts as somebody else.
 */
export const expectedUserHeader = (userId: string | null): Record<string, string> => (userId ? { "x-ev-expected-user": userId } : {});

export function csrfHeader(token = csrfToken()): Record<string, string> {
  return token ? { [CSRF_HEADER]: token } : {};
}
