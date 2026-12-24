// Browser → BFF fund-shares client. Thin typed fetchers over the BFF route handlers;
// the shapes are the schemas in `@/shared/contracts`. Transport, CSRF and session handling
// belong to `@/shared/lib/api-client`, which also parses each answer. No tokens are ever seen here —
// the BFF holds them.
//
// The fail-fast guards below reject with a `RequestError` rather than a bare `Error`, for
// the same reason the transport does: the rejection ends up on screen through
// `ResourceError`, and only a keyed error can be read there in the reader's language. The
// status is 400 because that is what the BFF would have answered had the call gone out.

import { getJson, postJson, RequestError } from "@/shared/lib/api-client";
import { wholeList } from "@/shared/lib/pages";
import type { AccruedFees, Allocation, AllocationList, FeePolicy, FeeStatement, FundNav, PositionList, Redemption, RedemptionList, Subscription, SubscriptionList } from "@/shared/contracts";
import { allocationListSchema, allocationSchema, feePolicySchema, fundNavSchema, redemptionSchema } from "@/shared/contracts/admin";
import { accruedFeesSchema, feeStatementSchema, positionListSchema, redemptionListSchema, subscriptionListSchema, subscriptionSchema } from "@/shared/contracts/funds";

/// The investor-facing catalog: `open` allocations only. Subscribing to anything else is
/// refused by the hub, so this is the only honest source for the fund picker.
export function fetchAllocations(): Promise<AllocationList> {
  return getJson("/api/allocations", allocationListSchema);
}

/// One product in any state, with what THIS caller may do in it. The catalog above drops
/// a `hidden` product even for a holder the operator has granted access to, so a page
/// about one product reads this and not the list. A product the caller may not see is a
/// 404, exactly as an unregistered one is.
export function fetchAllocation(service: string): Promise<Allocation> {
  if (!service.trim()) return Promise.reject(new RequestError("fund service required", 400, "err.fundServiceRequired"));
  return getJson(`/api/allocations/detail?service=${encodeURIComponent(service)}`, allocationSchema);
}

export function fetchPositions(): Promise<PositionList> {
  return getJson("/api/funds/positions", positionListSchema);
}

export function fetchFundNav(service: string): Promise<FundNav> {
  // Never issue a bare `/api/funds/nav` — the BFF 400s without ?service, so fail fast here.
  if (!service.trim()) return Promise.reject(new RequestError("fund service required", 400, "err.fundServiceRequired"));
  return getJson(`/api/funds/nav?service=${encodeURIComponent(service)}`, fundNavSchema);
}

/// What this fund charges. Readable whether or not the caller holds it — the terms are
/// part of deciding to buy in, not a detail revealed afterwards.
export function fetchFeePolicy(service: string): Promise<FeePolicy> {
  if (!service.trim()) return Promise.reject(new RequestError("fund service required", 400, "err.fundServiceRequired"));
  return getJson(`/api/funds/fee-policy?service=${encodeURIComponent(service)}`, feePolicySchema);
}

/// What the caller's holding owes right now, uncharged — the figure `value` has to be
/// read net of.
export function fetchAccruedFees(service: string): Promise<AccruedFees> {
  if (!service.trim()) return Promise.reject(new RequestError("fund service required", 400, "err.fundServiceRequired"));
  return getJson(`/api/funds/accrued-fees?service=${encodeURIComponent(service)}`, accruedFeesSchema);
}

// These three are read to their last page: the screens ask questions of the whole list
// ("is anything awaiting settlement?") that its first page cannot answer.

export async function fetchRedemptions(): Promise<RedemptionList> {
  const pages = await wholeList((query) => getJson(`/api/funds/redemptions?${query}`, redemptionListSchema));
  return { redemptions: pages.flatMap((page) => page.redemptions), next_cursor: null };
}

export async function fetchSubscriptions(): Promise<SubscriptionList> {
  const pages = await wholeList((query) => getJson(`/api/funds/subscriptions?${query}`, subscriptionListSchema));
  return { subscriptions: pages.flatMap((page) => page.subscriptions), next_cursor: null };
}

/// What the caller's holdings have been charged, newest first.
export async function fetchFeeStatement(): Promise<FeeStatement> {
  const pages = await wholeList((query) => getJson(`/api/funds/fees?${query}`, feeStatementSchema));
  return { assessments: pages.flatMap((page) => page.assessments), next_cursor: null };
}

// One page at a time, newest first, for the statement's "Load more".

const PAGE_SIZE = 20;
const pageQuery = (cursor: string | null) => (cursor === null ? `limit=${PAGE_SIZE}` : `limit=${PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`);

export const fetchSubscriptionsPage = (cursor: string | null): Promise<SubscriptionList> => getJson(`/api/funds/subscriptions?${pageQuery(cursor)}`, subscriptionListSchema);
export const fetchRedemptionsPage = (cursor: string | null): Promise<RedemptionList> => getJson(`/api/funds/redemptions?${pageQuery(cursor)}`, redemptionListSchema);
export const fetchFeePage = (cursor: string | null): Promise<FeeStatement> => getJson(`/api/funds/fees?${pageQuery(cursor)}`, feeStatementSchema);

/// `idempotency_key` names one intent of the user: the BFF answers a repeat of it with the
/// record it already made (see `shared/lib/idempotency.ts`).
export interface SubscribeBody {
  service: string;
  amount: string;
  idempotency_key: string;
}

export interface RedeemBody {
  service: string;
  units: string;
  idempotency_key: string;
}

export function submitSubscribe(body: SubscribeBody): Promise<Subscription> {
  return postJson("/api/funds/subscribe", body, subscriptionSchema);
}

export function submitRedeem(body: RedeemBody): Promise<Redemption> {
  return postJson("/api/funds/redeem", body, redemptionSchema);
}

export function cancelRedemption(redemptionId: string): Promise<Redemption> {
  return postJson("/api/funds/redemptions/cancel", { redemption_id: redemptionId }, redemptionSchema);
}
