// The investor's funds surface — `/api/funds/*` — as the invest BFF emits it
// (`cabinet/backend/src/dto.rs`, the `funds` and `fees` sections). A field added to a DTO
// there is added here in the same change. The shapes the console shares with this surface
// (`FundNav`, `Redemption`, `FeePolicy`) live in `./admin`.

import * as z from "zod/mini";

import { feeAssessmentSchema, redemptionSchema } from "./admin";
import { nav, nextCursor, openWord, signedUsdt, stamp, units, usdt } from "./wire";

/** The caller's holding in one fund. */
export const positionSchema = z.object({
  service: z.string(),
  /** The holding account: a pending redemption's units are in it, a sell order's are not.
   *  Neither what the holder owns nor what they can part with. */
  units,
  /** What the holder can redeem or sell now: the only figure a limit or a "max" reads. */
  units_free: units,
  /** Committed to resting sell orders and to pending redemptions. With `units_free` it is
   *  everything the holder owns. */
  units_in_orders: units,
  /** Current NAV per unit. */
  nav,
  /** Everything the holder owns, at `nav`. */
  value: usdt,
  /** Net cash invested at average cost. */
  cost_basis: usdt,
  /** `value − cost_basis`. */
  pnl: signedUsdt,
  /** When the NAV was marked; `"0"` for the seed NAV. */
  nav_as_of: stamp,
});
export type Position = z.infer<typeof positionSchema>;

export const positionListSchema = z.object({ positions: z.array(positionSchema) });
export type PositionList = z.infer<typeof positionListSchema>;

/** One posted valuation mark. */
export const navMarkSchema = z.object({ nav, aum: usdt, posted_at: stamp });
export type NavMark = z.infer<typeof navMarkSchema>;

/** The caller's holding valued at one instant. */
export const participationPointSchema = z.object({ at: stamp, value: usdt });
export type ParticipationPoint = z.infer<typeof participationPointSchema>;

/**
 * The performance chart's two series, oldest first (`GET /api/funds/nav/history`).
 * `truncated`: the window held more marks than the cap and the oldest were dropped.
 */
export const fundNavHistorySchema = z.object({
  allocation: z.string(),
  marks: z.array(navMarkSchema),
  participation: z.array(participationPointSchema),
  truncated: z.boolean(),
});
export type FundNavHistory = z.infer<typeof fundNavHistorySchema>;

/**
 * A subscription as the saga records it (`invest_domain::subscriptions::SubscriptionState`):
 * `reserving` and `reserved` are in flight — banking holds the cash, the relay mints and
 * captures — `settled` and `failed` are terminal.
 */
export type SubscriptionState = "reserving" | "reserved" | "settled" | "failed";

export const subscriptionSchema = z.object({
  id: z.string(),
  service: z.string(),
  cash: usdt,
  nav,
  units,
  state: openWord<SubscriptionState>(),
  /** A machine code — banking's refusal (`mandate_required`, …) or invest's own; `""` unless `failed`. */
  failure_reason: z.string(),
  created_at: stamp,
});
export type Subscription = z.infer<typeof subscriptionSchema>;

export const subscriptionListSchema = z.object({ subscriptions: z.array(subscriptionSchema), next_cursor: nextCursor });
export type SubscriptionList = z.infer<typeof subscriptionListSchema>;

/** What a subscription means to the reader: units in hand, on their way, or none. */
export type SubscriptionPhase = "settled" | "pending" | "failed";

/** An unknown state reads as pending: nothing says it failed, and nothing says it minted. */
export function subscriptionPhase(state: Subscription["state"]): SubscriptionPhase {
  if (state === "settled") return "settled";
  if (state === "failed") return "failed";
  return "pending";
}

export const redemptionListSchema = z.object({ redemptions: z.array(redemptionSchema), next_cursor: nextCursor });
export type RedemptionList = z.infer<typeof redemptionListSchema>;

/** The caller's own fee statement, newest first (`GET /api/funds/fees`). */
export const feeStatementSchema = z.object({ assessments: z.array(feeAssessmentSchema), next_cursor: nextCursor });
export type FeeStatement = z.infer<typeof feeStatementSchema>;

/** What the caller's holding owes right now without being charged. */
export const accruedFeesSchema = z.object({
  service: z.string(),
  configured: z.boolean(),
  management: usdt,
  performance: usdt,
  debt: usdt,
  total: usdt,
  high_water_mark: nav,
});
export type AccruedFees = z.infer<typeof accruedFeesSchema>;
