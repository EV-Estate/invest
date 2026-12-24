"use client";

import { useT } from "@evinvest/i18n/react";
import { PieChart } from "lucide-react";

import { Button, Card, CardAction, CardContent, CardHeader, CardTitle, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Progress, Skeleton } from "@evinvest/uikit";

import { cn } from "@/shared/lib/cn";
import { TipAnchor } from "@/shared/tips";
import { Link } from "@/shared/ui/cabinet-link";
import { StaggerItem } from "@/shared/ui/motion";
import { CARD_PAD, EMPTY_BOX } from "@/views/dashboard/lib/chrome";
import type { PositionList } from "@/shared/contracts";
import { ratioPct } from "@/shared/lib/money";
import type { Read } from "@/shared/lib/resource";
import { ReadState } from "@/shared/ui/read-state";
import { type Allocation, toAllocations } from "@/views/dashboard/lib/holdings";

// The caller's holdings as shares of the whole, one bar per allocation (#245: per
// allocation, never "the fund").
export function WhatIOwnCard({ holdings, titleOf, className }: { holdings: Read<PositionList>; titleOf: (service: string) => string; className?: string }) {
  const t = useT();
  const count = holdings.data?.positions.length;
  return (
    <StaggerItem as={Card} className={cn("gap-3.5 py-4 lg:gap-4 lg:py-5", className)}>
      <CardHeader className={CARD_PAD}>
        <CardTitle className="flex items-center gap-1.5">
          {t("dash.investedWhatIOwn", "Invested · what I own")}
          <TipAnchor anchor="dashboard.invested.allocation" />
        </CardTitle>
        {/* No count until the positions are read: "0 strategies" said to someone who has some. */}
        <CardAction className="text-xs font-medium tabular-nums text-ink-soft">
          {count !== undefined ? t("dash.strategyCount", "{n, plural, one {# strategy} other {# strategies}}", { n: count }) : holdings.error === null && <Skeleton className="h-4 w-16" />}
        </CardAction>
      </CardHeader>
      <CardContent className={CARD_PAD}>
        <ReadState read={holdings} skeleton={<Skeleton className="h-24 w-full" />} empty={{ when: ({ positions }) => positions.length === 0, show: <NothingInvested /> }}>
          {({ positions }) => <Slices allocations={toAllocations(positions, titleOf)} />}
        </ReadState>
      </CardContent>
    </StaggerItem>
  );
}
function NothingInvested() {
  const t = useT();
  return (
    <Empty className={EMPTY_BOX}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PieChart />
        </EmptyMedia>
        <EmptyTitle>{t("dash.nothingInvested", "Nothing invested yet")}</EmptyTitle>
        <EmptyDescription>{t("dash.nothingInvestedHint", "Subscribe to a strategy and the split of what you own shows up here.")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild variant="outline">
          <Link href="/invest">{t("dash.browseStrategies", "Browse strategies")}</Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function Slices({ allocations }: { allocations: Allocation[] }) {
  const total = allocations.reduce((sum, a) => sum + a.value, 0n);
  return (
    <div className="flex flex-col gap-4">
      {allocations.map((a, i) => {
        const pct = Math.round(ratioPct(a.value, total) ?? 0);
        return (
          <div key={`${a.name}-${i}`} className="flex flex-col gap-2">
            <div className="flex items-center">
              <span className="flex flex-1 items-center gap-2">
                <span className={cn("size-2.5 rounded-full", a.accent.dot)} />
                <span className="truncate text-sm font-medium text-ink-soft">{a.name}</span>
              </span>
              <span className="text-sm font-semibold tabular-nums text-ink">{pct}%</span>
            </div>
            <Progress value={pct} className={cn("h-1.5", a.accent.bar)} />
          </div>
        );
      })}
    </div>
  );
}
