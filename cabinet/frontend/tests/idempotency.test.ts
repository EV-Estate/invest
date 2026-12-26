import { describe, expect, it } from "vitest";

import type { ApiErrorCode } from "@/shared/contracts";
import { RequestError, SessionChangedError, SessionExpiredError } from "@/shared/lib/api-client";
import { closesAttempt, type Intent, INTENT_MAX_AGE_MS, intentFor, KEY_AFTER, keyForFingerprint } from "@/shared/lib/idempotency";

const NOW = 1_800_000_000_000;
const asked = { operation: "subscribe", service: "quy-nhon", amount: "100", userId: "a" } as const;
const previous: Intent = { ...asked, key: "old", createdAt: NOW };
const mint = () => "new";

describe("the key of an intent", () => {
  it("should be kept for the same request, with the time it was made", () => {
    expect(intentFor(previous, asked, NOW + 5000, mint)).toBe(previous);
  });

  it.each([
    ["amount", { amount: "101" }],
    ["product", { service: "da-nang" }],
    ["operation", { operation: "redeem" as const }],
    ["user", { userId: "b" }],
  ])("should be new for another %s", (_, change) => {
    const request = { ...asked, ...change };
    expect(intentFor(previous, request, NOW, mint)).toEqual({ ...request, key: "new", createdAt: NOW });
  });

  it("should be new for a first request", () => {
    expect(intentFor(null, asked, NOW, mint).key).toBe("new");
  });

  it("should live for a day and no longer", () => {
    expect(intentFor(previous, asked, NOW + INTENT_MAX_AGE_MS, mint).key).toBe("old");
    expect(intentFor(previous, asked, NOW + INTENT_MAX_AGE_MS + 1, mint).key).toBe("new");
  });

  it("should not change because the session is not known for a moment", () => {
    expect(intentFor(previous, { ...asked, userId: null }, NOW, mint).key).toBe("old");
    expect(intentFor({ ...previous, userId: null }, asked, NOW, mint).key).toBe("old");
  });

  it("should be a hyphenated UUID, the only form the BFF takes", () => {
    expect(intentFor(null, asked, NOW).key).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  });
});

it("should keep a console form's key for the same fingerprint only", () => {
  const first = keyForFingerprint(null, "x", () => "1");
  expect(keyForFingerprint(first, "x", () => "2")).toBe(first);
  expect(keyForFingerprint(first, "y", () => "2")).toEqual({ key: "2", fingerprint: "y" });
});

describe("whether an error ends the attempt", () => {
  const refused = (code: ApiErrorCode | null, status = 400, body: unknown = {}) => new RequestError("x", status, null, body, code);

  // Written out from the wire contract, not read from the table it checks.
  const KEPT: ApiErrorCode[] = ["internal", "rate_limited", "session_unavailable", "timeout", "unavailable", "upstream_failed", "csrf", "unauthenticated", "user_mismatch", "account_pending", "account_suspended"];
  const DROPPED: ApiErrorCode[] = [
    "access_required", "bad_request", "below_minimum", "capacity_exceeded", "conflict", "failed_precondition", "forbidden",
    // Refusals of a purchase or of the request for a mandate.
    "mandate_cap", "mandate_unavailable", "not_granted", "scope_closed",
    // Of the notification settings, which send no key.
    "channels_unavailable", "not_a_member", "notifications_unavailable", "required_topic", "unknown_channel", "unknown_topic",
    "idempotency_conflict", "insufficient_fund_cash", "insufficient_funds", "insufficient_units", "invalid_cursor", "invalid_idempotency_key", "mandate_required",
    "method_not_allowed", "money_refused", "money_unavailable", "not_enough_owners", "not_found", "not_implemented", "not_redeemable", "payload_too_large", "product_closed",
    "reauth_required", "scope_frozen", "stale_nav", "too_many_feeds", "user_frozen", "valuation_cooldown",
  ];

  it("should be decided for every code of the contract", () => {
    expect([...KEPT, ...DROPPED].sort()).toEqual(Object.keys(KEY_AFTER).sort());
  });

  it.each(KEPT)("should keep the key after %s", (code) => {
    expect(closesAttempt(refused(code))).toBe(false);
  });

  it.each(DROPPED)("should drop the key after %s", (code) => {
    expect(closesAttempt(refused(code))).toBe(true);
  });

  it("should go by the code and not by the status", () => {
    expect(closesAttempt(refused("money_unavailable", 503))).toBe(true);
    expect(closesAttempt(refused("unavailable", 503))).toBe(false);
  });

  it("should drop the key after a refusal with a code newer than this build", () => {
    expect(closesAttempt(refused(null, 412, { error: "x", code: "a_new_refusal" }))).toBe(true);
    expect(closesAttempt(refused(null, 502, { error: "x", code: "a_new_failure" }))).toBe(false);
  });

  it.each([
    ["no answer", new TypeError("Failed to fetch")],
    ["an answer that is not the BFF's", refused(null, 403)],
    ["an answer it could not read", refused(null, 200, { id: "s" })],
    ["an ended session", new SessionExpiredError()],
    ["a changed session", new SessionChangedError()],
  ])("should keep the key after %s", (_, error) => {
    expect(closesAttempt(error)).toBe(false);
  });
});
