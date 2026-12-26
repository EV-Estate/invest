"use client";

// The fund reads, cached once for every screen that shows them, plus the three mutations
// that move them. Views import from here, not from `../api/fund-client`.
//
// The catalog is the one read that is neither personal nor volatile: it is the operator's
// registry of open funds, it is asked for by the shell on EVERY signed-in screen, and it is
// what names a fund in Home's activity rows, in Operations, and on the product page. It gets
// a five-minute window and a sessionStorage mirror, so a reload paints the shell's product
// list before the network answers.

import {
  cancelRedemption as cancelRedemptionRequest,
  fetchAccruedFees,
  fetchAllocation,
  fetchAllocations,
  fetchFeePolicy,
  fetchFeeStatement,
  fetchFundNav,
  fetchPositions,
  fetchRedemptions,
  fetchSubscriptions,
  submitRedeem as submitRedeemRequest,
  submitSubscribe as submitSubscribeRequest,
  type RedeemBody,
  type SubscribeBody,
} from "@/entities/fund/api/fund-client";
import type { ApiErrorCode, Redemption, Subscription } from "@/shared/contracts";
import { RequestError } from "@/shared/lib/api-client";
import { TAG } from "@/shared/lib/cache-tags";
import { defineResource, revalidateTag } from "@/shared/lib/resource";

export const allocationsResource = defineResource({
  name: "fund.allocations",
  fetch: fetchAllocations,
  revalidate: 300,
  tags: [TAG.catalog],
  persist: true,
});

// One product, as the hub answers for THIS caller — the source the product page and the
// terminal resolve their product from, with the catalog only painting the first frame
// while this is in flight. Same window and the same mirror as the catalog: it is the same
// DTO, and a `hidden` product a holder was granted is no more personal than the
// `caller_access` the catalog already carries. Cleared with the catalog on `TAG.catalog`.
export const allocationDetailResource = defineResource({
  name: "fund.allocation",
  fetch: fetchAllocation,
  key: (service) => service,
  revalidate: 300,
  tags: [TAG.catalog],
  persist: true,
  enabled: (service) => service.trim().length > 0,
});

export const positionsResource = defineResource({
  name: "fund.positions",
  fetch: fetchPositions,
  tags: [TAG.positions],
});

export const redemptionsResource = defineResource({
  name: "fund.redemptions",
  fetch: fetchRedemptions,
  tags: [TAG.redemptions],
});

export const subscriptionsResource = defineResource({
  name: "fund.subscriptions",
  fetch: fetchSubscriptions,
  tags: [TAG.subscriptions],
});

export const feeStatementResource = defineResource({
  name: "fund.feeStatement",
  fetch: fetchFeeStatement,
  tags: [TAG.fees],
});

// NAV moves only when an operator posts a valuation, so a five-minute window costs nothing
// and a fund's page opens on the price it last showed. Fund-level market data, not the
// caller's — safe to mirror into sessionStorage. `enabled` keeps a screen that hasn't picked
// a fund yet from issuing the bare request the BFF answers with a 400.
export const fundNavResource = defineResource({
  name: "fund.nav",
  fetch: fetchFundNav,
  key: (service) => service,
  revalidate: 300,
  tags: [TAG.nav],
  persist: true,
  enabled: (service) => service.trim().length > 0,
});

// A fund's terms change only when an operator rewrites them, so they cache like the NAV
// does and a product page opens on the fee it last showed. Fund-level, not personal —
// safe to mirror into sessionStorage.
export const feePolicyResource = defineResource({
  name: "fund.feePolicy",
  fetch: fetchFeePolicy,
  key: (service) => service,
  revalidate: 300,
  tags: [TAG.fees],
  persist: true,
  enabled: (service) => service.trim().length > 0,
});

// The accrued figure moves with the clock — every second adds management fee — so it is
// NOT cached across sessions and NOT persisted: it is the caller's own liability, and a
// stale one shown next to a live NAV is worse than a spinner.
export const accruedFeesResource = defineResource({
  name: "fund.accruedFees",
  fetch: fetchAccruedFees,
  key: (service) => service,
  tags: [TAG.fees, TAG.positions],
  enabled: (service) => service.trim().length > 0,
});

const NAV_REFUSALS: ReadonlySet<ApiErrorCode | null> = new Set<ApiErrorCode>(["stale_nav", "capacity_exceeded"]);
const ACCOUNT_REFUSALS: ReadonlySet<ApiErrorCode | null> = new Set<ApiErrorCode>(["insufficient_funds", "mandate_cap", "mandate_required", "money_unavailable"]);

/** The hub refused on a price, a capacity or an account that is not the one on the screen: read
 *  them again, so that the reader decides on the current ones. */
async function rereadingRefused<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof RequestError && NAV_REFUSALS.has(error.apiCode)) revalidateTag(TAG.nav);
    if (error instanceof RequestError && ACCOUNT_REFUSALS.has(error.apiCode)) revalidateTag(TAG.account);
    throw error;
  }
}

/** Buy into a fund: banking holds the cash, and the relay mints the units once it captures it. */
export async function submitSubscribe(body: SubscribeBody): Promise<Subscription> {
  const subscription = await rereadingRefused(submitSubscribeRequest(body));
  revalidateTag(TAG.account, TAG.positions, TAG.subscriptions, TAG.fees);
  return subscription;
}

/** Sell units back. Nothing settles until an operator prices it, so no cash moves yet. */
export async function submitRedeem(body: RedeemBody): Promise<Redemption> {
  const redemption = await rereadingRefused(submitRedeemRequest(body));
  revalidateTag(TAG.positions, TAG.redemptions, TAG.fees);
  return redemption;
}

/** Withdraw a redemption request that hasn't been priced yet. */
export async function cancelRedemption(redemptionId: string): Promise<Redemption> {
  const cancelled = await cancelRedemptionRequest(redemptionId);
  revalidateTag(TAG.positions, TAG.redemptions, TAG.fees);
  return cancelled;
}
