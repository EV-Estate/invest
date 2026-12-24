"use client";

import { useT } from "@evinvest/i18n/react";
import type { CSSProperties } from "react";

import { allocationsResource, positionsResource } from "@/entities/fund/model/fund-resource";
import { useHydrated } from "@/shared/lib/use-hydrated";
import { type Read, type ResourceSeed, useSeededResource } from "@/shared/lib/resource";
import type { AllocationList, PositionList } from "@/shared/contracts";
import { StaggerItem } from "@/shared/ui/motion";
import { PageFrame } from "@/shared/ui/page-frame";
import { ResourceError } from "@/shared/ui/resource-error";
import { HoldingsPanel } from "@/views/dashboard/ui/holdings-panel";
import { PendingPanel } from "@/views/dashboard/ui/pending-panel";
import { PerfCard } from "@/views/dashboard/ui/perf-card";
import { Totals } from "@/views/dashboard/ui/totals";

// The portfolio: what the caller holds across allocations, how it has done, and what is in
// flight. Cash is the wallet's — banking's element on `/wallet` — so nothing here reads a balance.
//
// `initial` is the server's read of the same two (see the route) — absent while it streams,
// and per read: one that failed or timed out is simply missing, and that block makes the
// browser read it always made.
export interface DashboardSeed {
  positions?: ResourceSeed<PositionList>;
  catalog?: ResourceSeed<AllocationList>;
}

export function DashboardView({ initial }: { initial?: DashboardSeed }) {
  const t = useT();
  // Both reads are shared with other screens and cached, so a return paints the holdings on
  // the first frame. The catalog is the same registry the shell lists products from: a row
  // should name the product, not the slug that keys it.
  const positions = useSeededResource(positionsResource, initial?.positions);
  const catalogRead = useSeededResource(allocationsResource, initial?.catalog);
  // The arrival is for a screen the browser draws, not for figures already in the HTML.
  const entrance = useHydrated() && !initial?.positions;
  const catalog = catalogRead.data?.allocations;
  const held = positions.data?.positions;

  const titleOf = (service: string) => catalog?.find((a) => a.service === service)?.title ?? service;
  // The chart is per allocation, never "the fund" (#245): the first one the caller holds,
  // or — for an account that holds nothing yet — the first open product, so a new investor
  // sees what the curve of the thing on offer looks like. The catalog is only asked once the
  // positions have said there is no holding: after a failed read, its first product would be
  // someone else's curve under this caller's name.
  const own = held?.[0]?.service;
  const charted: Read<string> = {
    data: own ?? (held && catalog ? (catalog[0]?.service ?? "") : undefined),
    error: held ? catalogRead.error : positions.error,
    isValidating: (held ? catalogRead : positions).isValidating,
    refresh: (held ? catalogRead : positions).refresh,
  };

  return (
    <PageFrame entrance={entrance} title={t("dash.portfolio", "Portfolio")} description={t("dash.portfolioNav", "What you own, at the latest NAV.")}>
      {/* The DOM order is the reading order: the figures, then their history. */}
      <div className="grid gap-4 lg:grid-cols-(--dash-columns) lg:gap-6" style={{ "--dash-columns": "18rem minmax(0, 1fr)" } as CSSProperties}>
        <Totals holdings={positions} />
        <PerfCard holdings={positions} allocation={charted} />
      </div>
      {!catalog && catalogRead.error !== null && (
        <StaggerItem>
          <ResourceError message={t("dash.namesUnread", "The fund names did not load, so funds are shown by their codes.")} onRetry={() => void catalogRead.refresh()} retrying={catalogRead.isValidating} />
        </StaggerItem>
      )}
      <PendingPanel titleOf={titleOf} />
      <HoldingsPanel holdings={positions} titleOf={titleOf} />
    </PageFrame>
  );
}
