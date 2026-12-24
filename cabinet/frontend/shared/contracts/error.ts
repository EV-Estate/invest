// The BFF's error body, `{ "error": prose, "code": word }` (`cabinet/backend/src/error.rs`).
// The prose may change; the code is the contract, and the list there only grows.

const API_ERROR_CODES = [
  "bad_request",
  "conflict",
  "csrf",
  "failed_precondition",
  "forbidden",
  "internal",
  "method_not_allowed",
  "not_found",
  "not_implemented",
  "payload_too_large",
  "rate_limited",
  "reauth_required",
  "session_unavailable",
  "timeout",
  "too_many_feeds",
  "unauthenticated",
  "unavailable",
  "upstream_failed",
  "user_mismatch",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface ApiErrorBody {
  /** Absent when something other than the BFF answered. */
  error?: string;
  /** `null` for no code, and for one this build does not know. */
  code: ApiErrorCode | null;
}

export function parseApiError(body: unknown): ApiErrorBody {
  if (typeof body !== "object" || body === null) return { code: null };
  const code = "code" in body ? API_ERROR_CODES.find((known) => known === body.code) : undefined;
  return { code: code ?? null, ...("error" in body && typeof body.error === "string" ? { error: body.error } : {}) };
}
