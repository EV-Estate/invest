"use client";

// `/invest/[service]` — one product, in full.
//
// The list answers "how am I doing?"; this answers "what is this, and what do I want to
// do about it?". Dealing lives here rather than on the list because a subscription is a
// decision about one fund, and a form that appears under a row you happened to expand
// makes it look like a detail of the row rather than the point of the page.
//
// A slug that is not a registered allocation is a 404 from the hub — deliberately, since
// a page that rendered an unregistered service would be the same phantom-fund surface the
// registry exists to close. The product is read from the hub's detail route and not from
// the open catalog, because a `hidden` product this caller was granted is not listed
// (`selectProduct`).

import type { Translate } from "@evinvest/i18n";
import { useT } from "@evinvest/i18n/react";
import { useState } from "react";

import { Skeleton } from "@evinvest/uikit";

import { bookPolicyResource } from "@/entities/book/model/book-resource";
import { accruedFeesResource, allocationDetailResource, allocationsResource, feePolicyResource, fundNavResource, positionsResource, redemptionsResource } from "@/entities/fund/model/fund-resource";
import { AccountPanel } from "@/features/product-account";
import type { AccruedFees, Allocation, FeePolicy, FundNav, PositionList, RedemptionList } from "@/shared/contracts";
import type { BookPolicy } from "@/shared/contracts/book";
import { type ResourceSeed, useResource, useSeededResource } from "@/shared/lib/resource";
import { useHydrated } from "@/shared/lib/use-hydrated";
import { StaggerItem } from "@/shared/ui/motion";
import { PageFrame } from "@/shared/ui/page-frame";
import { ReadState } from "@/shared/ui/read-state";
import { ResourceError } from "@/shared/ui/resource-error";
import { SupportLink } from "@/shared/ui/support-link";
import { type BlockedReason, blockedReasonKey, heldPosition, isClosed, isInKind, isNotFound, selectProduct } from "@/views/invest/lib/product";
import { useRedeemDeal, useSubscribeDeal } from "@/views/invest/lib/use-deal";
import { AboutProduct, RiskNote } from "@/views/invest/ui/about-product";
import { Note } from "@/views/invest/ui/atoms";
import { InKindNote } from "@/views/invest/ui/backing-badge";
import { RedeemOutcome, SubscribeOutcome } from "@/views/invest/ui/deal-outcome";
import { OrderCard, type Side } from "@/views/invest/ui/order-card";
import { PropertyBlock } from "@/views/invest/ui/property-block";
import { FeeCard, SupplyCard } from "@/views/invest/ui/product-cards";
import { ProductHeader } from "@/views/invest/ui/product-header";
import { BackLink, HoldingStats, PriceOnly, ProductLoading, ProductMissing, ProductUnread } from "@/views/invest/ui/product-stats";
import { YourRequests } from "@/views/invest/ui/your-requests";

const blockedWords = (t: Translate): Record<BlockedReason, string> => ({
  "invest.blocked.closed": t("invest.blocked.closed", "This fund is closed to new subscriptions. Your units are unaffected — you can still redeem them in full."),
  "invest.blocked.locked": t("invest.blocked.locked", "This fund isn't open to you yet. You can see it, but subscribing stays locked until your access is raised. If you think you should have it:"),
  "invest.blocked.staleNav": t("invest.blocked.staleNav", "The fund's valuation is out of date, so dealing is paused until a fresh one is posted."),
  "invest.blocked.capReached": t("invest.blocked.capReached", "This fund has issued its full authorised supply, so it is not minting new units. Redemptions are unaffected."),
});

// `initial` is the server's read of this product (see the route) — absent while it streams,
// and per read: one that failed or timed out is simply missing, and its reader makes the
// browser read it always made. The catalog is not among them: the detail answers for it.
export interface ProductSeed {
  detail?: ResourceSeed<Allocation>;
  positions?: ResourceSeed<PositionList>;
  nav?: ResourceSeed<FundNav>;
  redemptions?: ResourceSeed<RedemptionList>;
  fee?: ResourceSeed<FeePolicy>;
  accrued?: ResourceSeed<AccruedFees>;
  book?: ResourceSeed<BookPolicy>;
}

export function ProductView({ service, initial }: { service: string; initial?: ProductSeed }) {
  const t = useT();
  const [picked, setPicked] = useState<Side | null>(null);
  const subscribing = useSubscribeDeal(service);
  const redeeming = useRedeemDeal(service);
  const onSide = (next: Side) => {
    subscribing.dismiss();
    redeeming.dismiss();
    setPicked(next);
  };
  const hydrated = useHydrated();

  // The detail and the positions decide what this product *is* to this caller:
  // open-and-unheld, open-and-held, closed-but-still-held, or hidden-but-granted. The
  // catalog and the positions were already read by the list this page is usually entered
  // from, so the product paints on the first frame while the detail confirms it.
  const detailRead = useSeededResource(allocationDetailResource, initial?.detail, service);
  const catalogList = useResource(allocationsResource);
  const positionList = useSeededResource(positionsResource, initial?.positions);
  const navRead = useSeededResource(fundNavResource, initial?.nav, service);
  const redemptionList = useSeededResource(redemptionsResource, initial?.redemptions);
  // Two separate reads on purpose: the terms are the fund's and cache for minutes, while
  // the accrued figure is the caller's own and moves every second the clock runs.
  const feeRead = useSeededResource(feePolicyResource, initial?.fee, service);
  const accruedRead = useSeededResource(accruedFeesResource, initial?.accrued, service);
  // Read here as well as in `TradeLink`: the liquidity line in "About" says whether the
  // book is a way out, and the same cached read answers both.
  const bookRead = useSeededResource(bookPolicyResource, initial?.book, service);
  const product = selectProduct(service, {
    detail: detailRead,
    catalog: catalogList.data?.allocations,
    positions: { data: positionList.data?.positions, isLoading: positionList.isLoading },
  });
  const nav = navRead.data ?? null;

  // An arrival only for what the browser draws: over a product already in the HTML it would
  // hide it until hydration, and the server's fallback is never hydrated, so it would stay hidden.
  const entrance = hydrated && !(initial?.detail && initial.positions);
  // In every state of the product: whether a request went through does not depend on it.
  const outcomes = (subscribeOpen: boolean, redeemOpen: boolean) => (
    <>
      <SubscribeOutcome service={service} deal={subscribing} formOpen={subscribeOpen} />
      <RedeemOutcome service={service} deal={redeeming} formOpen={redeemOpen} />
    </>
  );
  if (product === undefined) return <ProductLoading entrance={entrance} />;
  if (product === null) return <ProductMissing service={service}>{outcomes(false, false)}</ProductMissing>;
  if (product === "unread") return <ProductUnread reads={[detailRead, catalogList, positionList]}>{outcomes(false, false)}</ProductUnread>;

  const held = heldPosition(product);
  const closed = isClosed(product);
  const inKind = isInKind(product);
  // `posted_at` is 0 until an operator marks the fund, which is exactly when the hub is
  // still pricing at the bootstrap NAV of 1.0.
  const unmarked = nav !== null && nav.posted_at === "0";
  const blocked = blockedReasonKey(product, nav);
  // A closed product has one door left.
  const side: Side = closed ? "redeem" : (picked ?? "subscribe");
  // A receipt takes the form's place until the reader asks for a new order. Under a gate
  // the form stays: disabled, it says that there is no next one.
  const receipted = (side === "subscribe" ? subscribing.done : redeeming.done) !== null && blocked === null;
  const card = nav !== null && !(closed && held === null) && !receipted;

  return (
    <PageFrame width="content" entrance={entrance}>
      <StaggerItem>
        <BackLink />
      </StaggerItem>

      <ProductHeader product={product} nav={nav} bookSeed={initial?.book} />

      {!detailRead.data && detailRead.error !== null && !isNotFound(detailRead.error) && <ResourceError error={detailRead.error} onRetry={() => void detailRead.refresh()} retrying={detailRead.isValidating} />}

      {/* The two columns are one section: the order column opens and closes its own panels,
          and a stagger that also owned them would animate them from two directions. On a
          phone the order comes first. */}
      <StaggerItem className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-3 lg:order-2">
          {/* The gates, stated before the action rather than after a failed submit. */}
          {blocked && (
            <Note tone="amber">
              {blockedWords(t)[blocked]}
              {/* The lock is the one gate the reader cannot lift alone, so it carries the address. */}
              {blocked === "invest.blocked.locked" && (
                <>
                  {" "}
                  <SupportLink />
                </>
              )}
            </Note>
          )}
          {unmarked && !closed && <Note tone="muted">{t("invest.unmarkedNote", "No valuation posted yet — units price at the bootstrap NAV of 1.0 until the first mark.")}</Note>}
          {inKind && <InKindNote />}

          {outcomes(card && side === "subscribe", card && side === "redeem" && held !== null)}

          {/* What a deal can spend, and for a closed product where the cash of a redemption goes. */}
          {!(closed && held === null) && <AccountPanel service={service} />}

          {nav === null ? (
            <ReadState read={navRead} skeleton={<Skeleton className="h-64 w-full" />}>
              {() => null}
            </ReadState>
          ) : (
            card && (
              <OrderCard
                side={side}
                onSide={onSide}
                fund={product.title}
                nav={nav}
                held={held}
                positionsRead={positionList.data !== undefined}
                closed={closed}
                inKind={inKind}
                subscribeBlocked={blocked !== null}
                subscribing={subscribing}
                redeeming={redeeming}
              />
            )
          )}
        </div>

        <div className="min-w-0 space-y-5 lg:order-1">
          {/* Without the positions "you hold no units" would be a guess. */}
          <ReadState read={positionList} skeleton={<Skeleton className="h-40 w-full" />}>
            {() => (held ? <HoldingStats position={held} /> : <PriceOnly nav={navRead} unmarked={unmarked} />)}
          </ReadState>
          {held && <PropertyBlock service={service} holding={held.value} />}
          <YourRequests service={service} redemptions={redemptionList} />
          <RiskNote />
          <AboutProduct product={product} fee={feeRead} nav={navRead} book={bookRead} />
          <FeeCard policy={feeRead} accrued={held ? accruedRead : null} />
          <SupplyCard nav={navRead} />
        </div>
      </StaggerItem>
    </PageFrame>
  );
}
