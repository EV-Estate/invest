import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod/mini";

import { fetchAccount } from "@/entities/account/api/account-client";
import { shortfall } from "@/entities/account/lib/shortfall";
import { isWalletPage } from "@/entities/account/lib/wallet-pages";
import { accountSchema, mandateRequestSchema, mandateSchema } from "@/shared/contracts/account";
import { errorMessage } from "@/shared/lib/api-client";
import { asUsdt } from "@/shared/lib/money";

vi.mock("@/shared/lib/report-mismatch", () => ({ reportMismatch: vi.fn() }));

const ONE = 10n ** 18n;
const terms = { operations: ["reserve", "book_fill"], cap_per_op: "100", cap_24h: "500", cap_outstanding: "500", cap_book_fill_24h: "300" };
const mandate = { id: "m-1", operations: ["reserve", "book_fill"], cap_per_op: "100", cap_24h: "500", cap_outstanding: "500", used_24h: "30", outstanding: "30", expires_at: null };
const active = { account_scope: "invest", mandate_state: "active", balance: { available: "70", held: "30" }, mandate, terms };
const required = { account_scope: "invest", mandate_state: "required", balance: null, mandate: null, terms };
const incomplete = { ...active, mandate_state: "incomplete" };
const noAccess = { account_scope: "sa", mandate_state: "no_access", balance: null, mandate: null, terms: null };

const fits = (schema: z.ZodMiniType, body: unknown) => z.safeParse(schema, body).success;

describe("the schema of a product account", () => {
  it.each([
    ["required", required],
    ["incomplete", incomplete],
    ["active", active],
    ["no_access", noAccess],
  ])("should take an account whose mandate is %s", (state, body) => {
    expect(z.parse(accountSchema, body).mandate_state).toBe(state);
  });

  it("should keep an unknown balance, mandate and terms as null, never as zero", () => {
    expect(z.parse(accountSchema, noAccess)).toMatchObject({ balance: null, mandate: null, terms: null });
  });

  it("should read amounts exactly, and a mandate without an end as null", () => {
    expect(z.parse(accountSchema, active)).toMatchObject({ balance: { available: 70n * ONE, held: 30n * ONE }, mandate: { used_24h: 30n * ONE, expires_at: null } });
  });

  it("should keep a scope that this build does not know, so that it is never shown as invest", () => {
    expect(z.parse(accountSchema, { ...required, account_scope: "hotels" }).account_scope).toBe("hotels");
  });

  it.each(["account_scope", "mandate_state", "balance", "mandate", "terms"])("should refuse an answer without %s", (field) => {
    expect(fits(accountSchema, Object.fromEntries(Object.entries(active).filter(([name]) => name !== field)))).toBe(false);
  });

  it.each([
    ["a mandate state that is new", { mandate_state: "paused" }],
    ["a balance without held", { balance: { available: "1" } }],
    ["a balance as a number", { balance: { available: 70, held: "0" } }],
    ["a blank balance", { balance: { available: "", held: "0" } }],
    ["a negative balance", { balance: { available: "-1", held: "0" } }],
    ["a balance as text", { balance: "70" }],
    ["a mandate without its cap", { mandate: { ...mandate, cap_per_op: undefined } }],
    ["an end as a number", { mandate: { ...mandate, expires_at: 1_800_000_000 } }],
    ["terms without the cap on fills", { terms: { ...terms, cap_book_fill_24h: undefined } }],
  ])("should refuse %s", (_, change) => {
    expect(fits(accountSchema, { ...active, ...change })).toBe(false);
  });

  it("should take a mandate with an end", () => {
    expect(z.parse(mandateSchema, { ...mandate, expires_at: "1800000000" }).expires_at).toBe("1800000000");
  });

  it("should refuse a request for a mandate without a page or with a numeric end", () => {
    const request = { request_id: "r-1", grant_url: "https://evinvest.ltd/wallet/mandate?request=r-1", expires_at: "1900000000" };
    expect(fits(mandateRequestSchema, request)).toBe(true);
    expect(fits(mandateRequestSchema, { ...request, grant_url: undefined })).toBe(false);
    expect(fits(mandateRequestSchema, { ...request, expires_at: 1_900_000_000 })).toBe(false);
  });
});

describe("what the account lacks for an amount", () => {
  const hundred = asUsdt(100n * ONE);

  it("should be the difference when the amount is above the balance", () => {
    expect(shortfall(z.parse(accountSchema, active), hundred)).toBe(30n * ONE);
  });

  it("should be nothing when the balance covers the amount exactly", () => {
    expect(shortfall(z.parse(accountSchema, active), asUsdt(70n * ONE))).toBeNull();
  });

  it.each([
    ["before the account is read", undefined],
    ["without a mandate", z.parse(accountSchema, required)],
    ["without access", z.parse(accountSchema, noAccess)],
  ])("should not be said %s, because the balance is unknown and not zero", (_, account) => {
    expect(shortfall(account, hundred)).toBeNull();
  });
});

describe("the page that grants a mandate", () => {
  it("should be opened on the wallet's origin", () => {
    expect(isWalletPage("https://evinvest.ltd/wallet/mandate?request=r-1")).toBe(true);
  });

  it.each(["https://evil.test/wallet/mandate", "https://evinvest.ltd.evil.test/wallet", "http://evinvest.ltd/wallet", "javascript:alert(1)", "/wallet/mandate", ""])("should not be opened for %j", (url) => {
    expect(isWalletPage(url)).toBe(false);
  });
});

describe("a read of the account that fails", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { cookie: "" });
    const session = { authenticated: true, permissions: [], user: { userId: "a", email: "a@example.com", emailVerified: true, status: "active", role: "investor", isAdmin: false, roleIsBreakGlass: false } };
    vi.stubGlobal("fetch", async (url: string) => (url.endsWith("/auth/session") ? Response.json(session) : Response.json({ error: "prose", code: "money_unavailable" }, { status: 503 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("should be an error that says nothing was bought, not an account with a balance", async () => {
    const error = await fetchAccount("quy-nhon").catch((failure: unknown) => failure);
    expect(error).toMatchObject({ name: "RequestError", status: 503, code: "err.accountUnavailable" });
    expect(errorMessage(error, (_key, text) => text)).toBe("We couldn't read this account. Your money is not affected. Please try again.");
  });
});
