"use client";

// The first page of each list the statement shows. Older pages are the screen's own and are
// dropped whenever this one is read again, so a cursor never outlives the list it came from.

import { fetchFeePage, fetchRedemptionsPage, fetchSubscriptionsPage } from "@/entities/fund/api/fund-client";
import { TAG } from "@/shared/lib/cache-tags";
import { defineResource } from "@/shared/lib/resource";

export const subscriptionPageResource = defineResource({
  name: "fund.subscriptionPage",
  fetch: () => fetchSubscriptionsPage(null),
  revalidate: 60,
  tags: [TAG.subscriptions],
});

export const redemptionPageResource = defineResource({
  name: "fund.redemptionPage",
  fetch: () => fetchRedemptionsPage(null),
  revalidate: 60,
  tags: [TAG.redemptions],
});

export const feePageResource = defineResource({
  name: "fund.feePage",
  fetch: () => fetchFeePage(null),
  revalidate: 60,
  tags: [TAG.fees],
});
