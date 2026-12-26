// The BFF's error body, `{ "error": prose, "code": word }` (`cabinet/backend/src/error.rs`).
// The prose may change; the code is the contract, and the list there only grows.

const API_ERROR_CODES = [
  "access_required",
  "account_pending",
  "account_suspended",
  "bad_request",
  "below_minimum",
  "capacity_exceeded",
  "channels_unavailable",
  "conflict",
  "csrf",
  "failed_precondition",
  "forbidden",
  "idempotency_conflict",
  "insufficient_fund_cash",
  "insufficient_funds",
  "insufficient_units",
  "internal",
  "invalid_cursor",
  "invalid_idempotency_key",
  "mandate_cap",
  "mandate_required",
  "mandate_unavailable",
  "method_not_allowed",
  "money_refused",
  "money_unavailable",
  "not_a_member",
  "not_enough_owners",
  "not_found",
  "not_granted",
  "not_implemented",
  "not_redeemable",
  "notifications_unavailable",
  "payload_too_large",
  "product_closed",
  "rate_limited",
  "reauth_required",
  "required_topic",
  "scope_closed",
  "scope_frozen",
  "session_unavailable",
  "stale_nav",
  "timeout",
  "too_many_feeds",
  "unauthenticated",
  "unavailable",
  "unknown_channel",
  "unknown_topic",
  "upstream_failed",
  "user_frozen",
  "user_mismatch",
  "valuation_cooldown",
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
