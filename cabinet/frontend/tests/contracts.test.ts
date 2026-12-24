import { describe, expect, it } from "vitest";
import * as z from "zod/mini";

import { allocationSchema, feePolicySchema, fundNavSchema } from "@/shared/contracts/admin";
import { bookPolicySchema, orderHistorySchema, orderSchema } from "@/shared/contracts/book";
import { accruedFeesSchema, feeStatementSchema, fundNavHistorySchema, positionSchema, redemptionListSchema, subscriptionListSchema, subscriptionSchema } from "@/shared/contracts/funds";

const SERVICE = "quy-nhon";
const ONE = 10n ** 18n;

// The examples of the wire contract, as the BFF sends them.
const position = { service: SERVICE, units: "100", units_free: "35", units_in_orders: "90", nav: "1.25", value: "156.25", cost_basis: "120", pnl: "-36.25", nav_as_of: "1798000000" };
const subscription = { id: "s", service: SERVICE, cash: "250.5", nav: "1.25", units: "200.4", state: "reserved", failure_reason: "", created_at: "1798090000" };
const redemption = { id: "r", service: SERVICE, units: "40", nav: "", cash: "", state: "queued", failure_reason: "" };
const assessment = { id: "f", service: SERVICE, trigger: "period", nav: "1.25", management: "1.2", performance: "0", debt_opening: "0", charged_units: "0.96", charged_cash: "1.2", debt_carried: "0", high_water_mark: "1.25", assessed_at: "1798000000" };
const allocation = { service: SERVICE, title: "Quy Nhon", summary: "", icon: "real_estate", state: "open", access: "view", caller_access: "invest", backing: "cash", unit_cap: "1000", created_at: "0", updated_at: "0" };
const fundNav = { service: SERVICE, nav: "1.25", aum: "", units_outstanding: "10", posted_at: "0", stale: false, unit_cap: "1000", remaining_capacity: "990" };
const feePolicy = { service: SERVICE, configured: false, management_bps: 0, performance_bps: 0, hurdle_bps: 0, basis: "", crystallization: "", updated_at: "0", version: 0, effective_from: "0", pending: null };
const accrued = { service: SERVICE, configured: true, management: "1", performance: "0", debt: "0", total: "1", high_water_mark: "1.25" };
const bookPolicy = { service: SERVICE, book_open: true, taker_fee_bps: 10, price_tick: "0.01", lot_size: "0.0001", market_slippage_bps: 50, allow_unbacked_trading: false, updated_at: "0" };
const history = { allocation: SERVICE, marks: [{ nav: "1", aum: "10", posted_at: "1" }], participation: [{ at: "1", value: "10" }], truncated: false };
const order = {
  id: "o", service: SERVICE, user_id: "a", side: "buy", kind: "limit", tif: "gtc", price: "1.25", size: "4", filled: "0", remaining: "4",
  avg_fill_price: "", fee_paid: "0", state: "open", reject_reason: "", cancel_reason: "", client_order_id: "", created_at: "1", updated_at: "1",
};

interface Case {
  name: string;
  schema: z.ZodMiniType;
  body: Record<string, unknown>;
  /** A field of the body that holds an amount, and one that does not. */
  money: string;
  other: string;
}

const CASES: Case[] = [
  { name: "position", schema: positionSchema, body: position, money: "units_free", other: "nav_as_of" },
  { name: "subscription", schema: subscriptionSchema, body: subscription, money: "cash", other: "state" },
  { name: "allocation", schema: allocationSchema, body: allocation, money: "unit_cap", other: "title" },
  { name: "fund NAV", schema: fundNavSchema, body: fundNav, money: "nav", other: "stale" },
  { name: "accrued fees", schema: accruedFeesSchema, body: accrued, money: "total", other: "configured" },
  { name: "book policy", schema: bookPolicySchema, body: bookPolicy, money: "price_tick", other: "book_open" },
  { name: "order", schema: orderSchema, body: order, money: "remaining", other: "id" },
];

const fits = (schema: z.ZodMiniType, body: unknown) => z.safeParse(schema, body).success;

describe.each(CASES)("the schema of a $name", ({ schema, body, money, other }) => {
  it("should take what the BFF sends", () => {
    expect(z.safeParse(schema, body)).toMatchObject({ success: true });
  });

  it("should take a field that it does not know", () => {
    expect(fits(schema, { ...body, added_later: 1 })).toBe(true);
  });

  it.each(Object.keys(body))("should refuse a body without %s", (field) => {
    const rest = Object.entries(body).filter(([name]) => name !== field);
    expect(fits(schema, Object.fromEntries(rest))).toBe(false);
  });

  it("should refuse a wrong type", () => {
    expect(fits(schema, { ...body, [other]: 7 })).toBe(false);
    expect(fits(schema, { ...body, [other]: null })).toBe(false);
  });

  it.each([1.5, "1.0000000000000000001", "1e3", "1,5", " 1", "NaN", "abc", "-1", null])("should refuse %j for an amount", (amount) => {
    expect(fits(schema, { ...body, [money]: amount })).toBe(false);
  });

  it("should take an amount with all 18 decimals", () => {
    expect(z.safeParse(schema, { ...body, [money]: "9007199254740993.000000000000000001" })).toMatchObject({ success: true, data: { [money]: 9007199254740993n * ONE + 1n } });
  });
});

describe("the fund's fee policy and its history", () => {
  it("should fit", () => {
    expect(fits(feePolicySchema, feePolicy)).toBe(true);
    expect(fits(fundNavHistorySchema, history)).toBe(true);
  });
  it("should not fit with a rate as text or a mark without its NAV", () => {
    expect(fits(feePolicySchema, { ...feePolicy, management_bps: "200" })).toBe(false);
    expect(fits(fundNavHistorySchema, { ...history, marks: [{ aum: "10", posted_at: "1" }] })).toBe(false);
  });
});

describe("a figure", () => {
  it("should be exact, and negative only where a loss is possible", () => {
    expect(z.parse(positionSchema, position)).toMatchObject({ units_free: 35n * ONE, pnl: (-3625n * ONE) / 100n });
    expect(fits(positionSchema, { ...position, value: "-1" })).toBe(false);
  });

  it("should be null and not zero where the BFF has none yet", () => {
    expect(z.parse(fundNavSchema, fundNav).aum).toBeNull();
    expect(z.parse(redemptionListSchema, { redemptions: [redemption], next_cursor: null }).redemptions[0]).toMatchObject({ nav: null, cash: null });
    expect(z.parse(orderSchema, order).avg_fill_price).toBeNull();
  });

  it("should not be blank where the BFF always has one", () => {
    expect(fits(positionSchema, { ...position, units_free: "" })).toBe(false);
  });
});

describe("a word that this build does not know", () => {
  it("should be kept where the BFF may add one", () => {
    expect(z.parse(subscriptionSchema, { ...subscription, state: "on_hold" }).state).toBe("on_hold");
    expect(z.parse(allocationSchema, { ...allocation, icon: "gold" }).icon).toBe("gold");
  });

  it.each(["state", "access", "caller_access", "backing"])("should be refused for the %s of a product, which decides what the reader may do", (field) => {
    expect(fits(allocationSchema, { ...allocation, [field]: "new_word" })).toBe(false);
  });
});

describe.each([
  { name: "subscriptions", schema: subscriptionListSchema, field: "subscriptions", row: subscription },
  { name: "redemptions", schema: redemptionListSchema, field: "redemptions", row: redemption },
  { name: "fee statement", schema: feeStatementSchema, field: "assessments", row: assessment },
  { name: "order history", schema: orderHistorySchema, field: "orders", row: order },
])("a page of $name", ({ schema, field, row }) => {
  it("should fit with and without a next page", () => {
    expect(fits(schema, { [field]: [row], next_cursor: "c" })).toBe(true);
    expect(fits(schema, { [field]: [], next_cursor: null })).toBe(true);
  });
  it("should not fit without the list, without the cursor, or with one bad row", () => {
    expect(fits(schema, { next_cursor: null })).toBe(false);
    expect(fits(schema, { [field]: [row] })).toBe(false);
    expect(fits(schema, { [field]: [row, {}], next_cursor: null })).toBe(false);
  });
});
