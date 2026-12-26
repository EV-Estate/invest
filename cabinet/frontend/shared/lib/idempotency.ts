// One key per intent of the user. A money request that got no answer may have gone through,
// so a retry must be recognised as the same request — and a changed amount must not be.

import { RequestError } from "@/shared/lib/api-client";
import type { ApiErrorCode } from "@/shared/contracts";

export type MoneyOperation = "subscribe" | "redeem";

export interface MoneyRequest {
  operation: MoneyOperation;
  service: string;
  /** As it goes over the wire (`toWire`), so that equal amounts are equal strings. */
  amount: string;
  /** `null` while the session is not known. */
  userId: string | null;
}

export interface Intent extends MoneyRequest {
  key: string;
  /** When the key was made, in unix milliseconds. A retry does not move it. */
  createdAt: number;
}

/**
 * invest-core remembers a key for good, so the limit is the reader's: a day later "the same
 * amount again" is more likely a new decision than a retry.
 */
export const INTENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const isExpired = (intent: Intent, now: number): boolean => now - intent.createdAt > INTENT_MAX_AGE_MS;

/** An unknown user is not another one: the form is mounted anew when the user changes. */
export const isSameUser = (intent: Intent, userId: string | null): boolean => intent.userId === null || userId === null || intent.userId === userId;

/** `previous` while the request is still the same one, an intent with a fresh key otherwise. */
export function intentFor(previous: Intent | null, request: MoneyRequest, now: number, mint: () => string = () => crypto.randomUUID()): Intent {
  const same =
    previous !== null &&
    previous.operation === request.operation &&
    previous.service === request.service &&
    previous.amount === request.amount &&
    isSameUser(previous, request.userId) &&
    !isExpired(previous, now);
  return same ? previous : { ...request, key: mint(), createdAt: now };
}

export interface SubmissionKey {
  key: string;
  /** What the key names, as it would go over the wire. */
  fingerprint: string;
}

/** The same rule for a console form, whose request is more than an amount and whose key
 *  lives as long as the form does. */
export function keyForFingerprint(previous: SubmissionKey | null, fingerprint: string, mint: () => string = () => crypto.randomUUID()): SubmissionKey {
  return previous?.fingerprint === fingerprint ? previous : { key: mint(), fingerprint };
}

/**
 * What each error says of the key, for a request that carries one. `drop`: this request is
 * closed, and the next try is a new one. `keep`: nobody knows what became of it, and only the
 * same key finds out. Nothing is sent again without the reader's click.
 *
 * invest-core records a refusal under its key and answers it for good, so a key kept after a
 * refusal would meet the same refusal for ever.
 */
export const KEY_AFTER: Readonly<Record<ApiErrorCode, "keep" | "drop">> = {
  // No verdict: the request may have been acted on.
  internal: "keep",
  rate_limited: "keep",
  session_unavailable: "keep",
  timeout: "keep",
  unavailable: "keep",
  upstream_failed: "keep",

  // Stopped at the BFF's door, before the key was looked up: says nothing of an earlier try.
  csrf: "keep",
  unauthenticated: "keep",
  user_mismatch: "keep",

  // A recorded request is answered before the account is checked, so this one says that
  // nothing is recorded yet: the same key is still good once the account is.
  account_pending: "keep",
  account_suspended: "keep",

  // The key itself is no good.
  idempotency_conflict: "drop",
  invalid_idempotency_key: "drop",

  // Closed on the server. After `money_unavailable` banking may still hold the cash, for an
  // hour at most; after `stale_nav` only a new key gets the current price.
  money_unavailable: "drop",
  stale_nav: "drop",

  // Refused, and nothing was created.
  access_required: "drop",
  bad_request: "drop",
  below_minimum: "drop",
  capacity_exceeded: "drop",
  conflict: "drop",
  failed_precondition: "drop",
  forbidden: "drop",
  insufficient_fund_cash: "drop",
  insufficient_funds: "drop",
  insufficient_units: "drop",
  mandate_cap: "drop",
  mandate_required: "drop",
  mandate_unavailable: "drop",
  method_not_allowed: "drop",
  money_refused: "drop",
  not_found: "drop",
  not_granted: "drop",
  not_implemented: "drop",
  not_redeemable: "drop",
  payload_too_large: "drop",
  product_closed: "drop",
  scope_closed: "drop",
  scope_frozen: "drop",
  user_frozen: "drop",
  valuation_cooldown: "drop",

  // Never an answer to a request with a key.
  channels_unavailable: "drop",
  invalid_cursor: "drop",
  not_a_member: "drop",
  not_enough_owners: "drop",
  notifications_unavailable: "drop",
  reauth_required: "drop",
  required_topic: "drop",
  too_many_feeds: "drop",
  unknown_channel: "drop",
  unknown_topic: "drop",
};

const namesCode = (body: unknown): boolean => typeof body === "object" && body !== null && "code" in body && typeof body.code === "string";

/** Whether the BFF closed this attempt, so the next one is a new intent with a new key. */
export function closesAttempt(error: unknown): boolean {
  if (!(error instanceof RequestError)) return false;
  if (error.apiCode !== null) return KEY_AFTER[error.apiCode] === "drop";
  // A code newer than this build is a refusal when its status says so. An answer without any
  // code is not the BFF's, and tells nothing.
  return error.status >= 400 && error.status < 500 && namesCode(error.body);
}
