// The page a sign-in started on, kept across an OAuth round trip.
//
// concierge sends the browser back only to a registered address, compared byte for byte, so
// the page cannot travel in that URL. It waits in this tab's sessionStorage instead, and
// `ui/sign-in-return.tsx` picks it up where the round trip lands.

import { BASE_PATH, isNonPagePath, zonePathname } from "@/shared/config/base-path";
import { SIGN_IN_PARAM } from "@/shared/lib/session-gate";

/** What concierge puts on the landing when the provider's round trip failed. */
export const AUTH_ERROR_PARAM = "auth_error";

const KEY = "ev.cabinet.sign-in-return";
/** Long enough for a provider's password and second factor, short enough that a forgotten one starts nothing. */
const TTL_MS = 10 * 60_000;

const MAX_LENGTH = 2048;
const VISIBLE_ASCII = /^[\x21-\x7e]+$/;
// The same refusals as the BFF's `return_target` (backend/src/routes/auth.rs).
const FORBIDDEN = /\\|\/\/|\.\.|%2e|%2f|%5c/i;

/** `raw` when it is a cabinet page of this origin, as a document path; otherwise null. */
export function safeReturnPage(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > MAX_LENGTH || !VISIBLE_ASCII.test(raw) || FORBIDDEN.test(raw)) return null;
  const pathname = raw.split(/[?#]/, 1)[0] ?? "";
  if (pathname !== BASE_PATH && !pathname.startsWith(`${BASE_PATH}/`)) return null;
  if (isNonPagePath(pathname.slice(BASE_PATH.length)) || zonePathname(pathname) === "/login") return null;
  return raw;
}

/** The document path of a page as it reads without the sign-in dialog; the cabinet's root when it cannot be returned to. */
export function returnPageOf(routerPath: string, params: URLSearchParams): string {
  const rest = new URLSearchParams(params);
  rest.delete(SIGN_IN_PARAM);
  rest.delete(AUTH_ERROR_PARAM);
  const search = rest.toString();
  return safeReturnPage(`${BASE_PATH}${routerPath === "/" ? "" : routerPath}${search ? `?${search}` : ""}`) ?? BASE_PATH;
}

export function rememberReturnPage(page: string, now = Date.now()): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify({ page, at: now }));
  } catch {
    // Storage blocked: the sign-in still works and ends on the cabinet's root.
  }
}

export function forgetReturnPage(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** The remembered page, once: taking it removes it, so a failed sign-in cannot loop. */
export function takeReturnPage(now = Date.now()): string | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (raw === null) return null;
    window.sessionStorage.removeItem(KEY);
    const kept: unknown = JSON.parse(raw);
    if (typeof kept !== "object" || kept === null || !("page" in kept) || !("at" in kept) || typeof kept.at !== "number") return null;
    const age = now - kept.at;
    return age >= 0 && age < TTL_MS ? safeReturnPage(kept.page) : null;
  } catch {
    return null;
  }
}
