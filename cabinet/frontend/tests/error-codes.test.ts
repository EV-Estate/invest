import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod/mini";

import type { ApiErrorCode } from "@/shared/contracts";
import { errorMessage, getJson, refusalText, RequestError } from "@/shared/lib/api-client";

const reported = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/report-mismatch", () => ({ reportMismatch: reported }));

const english = (_key: string, text: string) => text;
const PROSE = "the BFF's own sentence";

let answer: () => Response;
const failure = () => getJson("/api/x", z.object({ ok: z.number() })).catch((error: unknown) => error);

beforeEach(() => {
  reported.mockClear();
  vi.stubGlobal("document", { cookie: "" });
  const session = { authenticated: true, permissions: [], user: { userId: "a", email: "a@example.com", emailVerified: true, status: "active", role: "investor", isAdmin: false, roleIsBreakGlass: false } };
  vi.stubGlobal("fetch", async (url: string) => (url.endsWith("/auth/session") ? Response.json(session) : answer()));
});
afterEach(() => vi.unstubAllGlobals());

describe("what the reader is told", () => {
  it.each<[ApiErrorCode, number, string]>([
    ["access_required", 412, "err.accessRequired"],
    ["account_pending", 412, "err.accountPending"],
    ["account_suspended", 403, "err.accountSuspended"],
    ["below_minimum", 400, "err.belowMinimum"],
    ["capacity_exceeded", 400, "err.capacityExceeded"],
    ["channels_unavailable", 501, "err.channelsUnavailable"],
    ["idempotency_conflict", 409, "err.idempotencyConflict"],
    ["insufficient_fund_cash", 400, "err.insufficientFundCash"],
    ["insufficient_funds", 412, "err.insufficientFunds"],
    ["insufficient_units", 400, "err.insufficientUnits"],
    ["invalid_cursor", 400, "err.invalidCursor"],
    ["invalid_idempotency_key", 400, "err.invalidIdempotencyKey"],
    ["mandate_cap", 412, "err.mandateCap"],
    ["mandate_required", 412, "err.mandateRequired"],
    ["mandate_unavailable", 412, "err.mandateUnavailable"],
    ["money_unavailable", 503, "err.moneyUnavailable"],
    ["money_refused", 412, "err.moneyRefused"],
    ["not_a_member", 412, "err.notAMember"],
    ["not_granted", 412, "err.notGranted"],
    ["not_redeemable", 412, "err.notRedeemable"],
    ["notifications_unavailable", 503, "err.notificationsUnavailable"],
    ["product_closed", 400, "err.productClosed"],
    ["reauth_required", 403, "err.reauthRequired"],
    ["required_topic", 412, "err.requiredTopic"],
    ["scope_closed", 412, "err.scopeClosed"],
    ["scope_frozen", 412, "err.scopeFrozen"],
    ["stale_nav", 400, "err.staleNav"],
    ["unknown_channel", 400, "err.unknownChannel"],
    ["unknown_topic", 400, "err.unknownTopic"],
    ["user_frozen", 412, "err.userFrozen"],
    ["valuation_cooldown", 412, "err.valuationCooldown"],
  ])("should be our own words for %s", async (code, status, key) => {
    answer = () => Response.json({ error: PROSE, code }, { status });
    const error = await failure();
    expect(error).toMatchObject({ name: "RequestError", status, code: key, apiCode: code });
    const words = errorMessage(error, english);
    expect(words).not.toBe("");
    expect(words).not.toBe(PROSE);
  });

  it.each<ApiErrorCode>(["bad_request", "conflict", "failed_precondition", "forbidden"])("should be the BFF's sentence for %s, which covers many refusals", async (code) => {
    answer = () => Response.json({ error: PROSE, code }, { status: 400 });
    expect(errorMessage(await failure(), english)).toBe(PROSE);
  });

  it.each([
    [400, "Something went wrong on our side. Please try again."],
    [403, "You don't have access to this."],
    [503, "The service is temporarily unavailable. Please try again."],
  ])("should be our general words for a code newer than this build, status %i", async (status, words) => {
    answer = () => Response.json({ error: PROSE, code: "a_new_code" }, { status });
    const error = await failure();
    expect(error).toMatchObject({ message: PROSE, apiCode: null });
    expect(errorMessage(error, english)).toBe(words);
  });

  it("should not depend on the BFF's sentence", async () => {
    const told = async (error: string) => {
      answer = () => Response.json({ error, code: "stale_nav" }, { status: 400 });
      return errorMessage(await failure(), english);
    };
    expect(await told("one text")).toBe(await told("insufficient_funds"));
  });

  it("should be general for something that is not our error", () => {
    expect(errorMessage("a thrown string", english)).toBe("Something went wrong on our side. Please try again.");
  });
});

describe("an answer that does not have the agreed shape", () => {
  it.each([{ ok: "1" }, {}, null, []])("should be an error and a report, not a value: %j", async (body) => {
    answer = () => Response.json(body);
    const error = await failure();
    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ code: "err.unreadable", apiCode: null });
    expect(reported).toHaveBeenCalledOnce();
  });
});

describe("the reason of a failed deal", () => {
  it("should borrow the words of the error with the same name", () => {
    expect(refusalText("insufficient_funds", english)).toBe("There isn't enough money for this on the account that pays for this product.");
  });
  it.each(["hold_not_active", "units_unavailable", ""])("should be left to the caller when it has no words here: %j", (reason) => {
    expect(refusalText(reason, english)).toBeNull();
  });
});
