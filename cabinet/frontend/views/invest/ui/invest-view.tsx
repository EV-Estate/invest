"use client";

// `/invest` — the catalog: what the whole holding is worth and one card per product. Headed "Invest" and not "Your fund shares": most readers arrive
// here holding nothing, and a product is chosen from this list (#384).
//
// Two rounds of layout have been thrown away here. First the dealing forms, which made
// the list read as a stack of forms. Then the wide table-ish rows that replaced them:
// they left the left half of every row empty while the figures crowded the right edge,
// and two summary cards stretched to a shared height they had no content for. The page
// is now a single dense band plus a grid — nothing is sized by anything other than what
// is in it.

import { useT } from "@evinvest/i18n/react";
import { Sparkles } from "lucide-react";
import { useMemo } from "react";

import { Card, CardContent, Skeleton } from "@evinvest/uikit";

import { summariseHoldings } from "@/entities/fund/lib/holdings";
import { allocationsResource, positionsResource, redemptionsResource } from "@/entities/fund/model/fund-resource";
import { cn } from "@/shared/lib/cn";
import { bothReads, type Read, type ResourceSeed, useSeededResource } from "@/shared/lib/resource";
import { useHydrated } from "@/shared/lib/use-hydrated";
import type { Allocation, AllocationList, Position, PositionList, RedemptionList } from "@/shared/contracts";
import { TipAnchor } from "@/shared/tips";
import { StaggerItem } from "@/shared/ui/motion";
import { PAGE_GAP, PageFrame, SectionLabel } from "@/shared/ui/page-frame";
import { ReadState } from "@/shared/ui/read-state";
import { buildProducts, heldPosition } from "@/views/invest/lib/product";
import { PortfolioBand } from "@/views/invest/ui/portfolio-band";
import type { ProductCardSeed } from "@/views/invest/ui/product-card";
import { SeededProductCard } from "@/views/invest/ui/seeded-product-card";

// `initial` is the server's read of the same lists (see the route) — absent while it streams,
// and per read: one that failed or timed out is simply missing, and its reader makes the
// browser read it always made. `cards` lands later than the lists: each card's reads can
// only start once the lists have named the products.
export interface InvestSeed {
  positions?: ResourceSeed<PositionList>;
  catalog?: ResourceSeed<AllocationList>;
  redemptions?: ResourceSeed<RedemptionList>;
  /** Keyed by service. Never rejects: a card whose reads failed is just absent from it. */
  cards?: Promise<Readonly<Record<string, ProductCardSeed>>>;
}

export function InvestView({ initial }: { initial?: InvestSeed }) {
  const t = useT();
  const positionList = useSeededResource(positionsResource, initial?.positions);
  const catalogList = useSeededResource(allocationsResource, initial?.catalog);
  const redemptionList = useSeededResource(redemptionsResource, initial?.redemptions);
  const hydrated = useHydrated();

  const reads = bothReads(catalogList, positionList);

  return (
    // An arrival only for what the browser draws: over cards already in the HTML it would hide
    // them until hydration, and the server's fallback is never hydrated, so it would stay hidden.
    <PageFrame title={t("invest.title", "Invest")} width="content" entrance={hydrated && !(initial?.catalog && initial.positions)}>
      {/* `invest.overview` is a SECTION tip — a descriptor block, not an inline ⓘ — so
          it cannot live inside the heading row: it laid a full-width bordered box across
          the title. It belongs under the header, which is also the one place this
          explanation should live (the hand-written subtitle that used to sit here said
          the same thing in slightly different words). */}
      <StaggerItem>
        <TipAnchor anchor="invest.overview" />
      </StaggerItem>

      <ReadState
        read={reads}
        className={cn("flex flex-col", PAGE_GAP)}
        skeleton={
          <StaggerItem className="space-y-4">
            <Skeleton className="h-28 w-full" />
            <div className="grid gap-4 lg:grid-cols-2">
              <Skeleton className="h-96 w-full" />
              <Skeleton className="h-96 w-full" />
            </div>
          </StaggerItem>
        }
      >
        {([catalog, positions]) => <Catalog catalog={catalog.allocations} positions={positions.positions} redemptions={redemptionList} cards={initial?.cards} />}
      </ReadState>
    </PageFrame>
  );
}
function Catalog({ catalog, positions, redemptions, cards }: { catalog: Allocation[]; positions: Position[]; redemptions: Read<RedemptionList>; cards: InvestSeed["cards"] }) {
  const t = useT();
  const products = useMemo(() => buildProducts(catalog, positions), [catalog, positions]);
  const held = products.flatMap((product) => heldPosition(product) ?? []);

  return (
    <>
      <PortfolioBand holdings={summariseHoldings(held)} funds={held.length} queued={redemptions} />

      <StaggerItem as="section" className="space-y-3">
        <SectionLabel className="flex items-center gap-2">
          {t("invest.products", "Products")}
          {products.length > 0 && <span className="rounded-full bg-primary/15 px-2 py-0.5 text-xs font-semibold text-primary-ink">{products.length}</span>}
        </SectionLabel>
        {products.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center gap-2 py-16 text-center text-ink-soft">
              <Sparkles className="size-6" />
              <p className="text-sm">{t("invest.noFunds", "No funds are open for subscription right now.")}</p>
              <p className="max-w-sm text-xs">{t("invest.noFundsHint", "A fund appears here once it is registered and opened for subscription. Nothing you hold is affected.")}</p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {products.map((product) => (
              <SeededProductCard key={product.service} product={product} seeds={cards} />
            ))}
          </div>
        )}
      </StaggerItem>
    </>
  );
}
