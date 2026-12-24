"use client";

// The hero of the dashboard: the portfolio value, its all-time badge, and the performance
// chart of the allocation the caller holds. Mobile (Figma `cabinet/mobile/home`) reads it
// as page content, not as a card: the value sits flat on the background, the range switch
// spans the width below it, and only the plot is boxed — with its legend above. From `lg`
// the whole block is the desktop card again.

import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import type { Translate } from "@evinvest/i18n";
import { useLocale, useT } from "@evinvest/i18n/react";
import { Badge, Card, CardContent, Skeleton, ToggleGroup, ToggleGroupItem } from "@evinvest/uikit";
import { useCallback, useState } from "react";

import { HISTORY_RANGES, type HistoryRange, isHistoryRange, rangeFrom } from "@/entities/fund/lib/nav-series";
import { cn } from "@/shared/lib/cn";
import { type Usdt, VALENCE_TONE } from "@/shared/lib/money";
import { AnimatedNumber, StaggerItem } from "@/shared/ui/motion";
import { TipAnchor } from "@/shared/tips";
import { SectionLabel } from "@/shared/ui/page-frame";
import { CARD_FROM_LG } from "@/views/dashboard/lib/chrome";
import type { PositionList } from "@/shared/contracts";
import type { Read } from "@/shared/lib/resource";
import { ReadState } from "@/shared/ui/read-state";
import { formatPct, formatUsd, valence } from "@/views/dashboard/lib/format";
import { summariseHoldings } from "@/entities/fund/lib/holdings";
import { PerfChart } from "@/views/dashboard/ui/perf-chart";

// i18n-max: 4 — four equal columns of a grid segmented control on mobile.
const rangeLabels = (t: Translate): Readonly<Record<HistoryRange, string>> => ({
  "1m": t("dash.range.1m", "1M"),
  "6m": t("dash.range.6m", "6M"),
  "1y": t("dash.range.1y", "1Y"),
  all: t("dash.range.all", "All"),
});

export interface PerfCardProps {
  holdings: Read<PositionList>;
  /** The allocation the chart draws, once the dashboard knows which. */
  allocation: Read<string>;
  className?: string;
}

export function PerfCard({ holdings, allocation, className }: PerfCardProps) {
  const t = useT();
  const locale = useLocale();
  // Bound once per locale: AnimatedNumber restarts its count whenever the identity of
  // `format` changes, and a fresh closure every render would restart it every render.
  const usd = useCallback((value: Usdt) => formatUsd(value, locale), [locale]);
  // The window's lower bound is fixed when the range is picked, not derived on every
  // render: the clock is read in the click handler, and "all" — the initial range — needs
  // no clock at all.
  const [span, setSpan] = useState<{ range: HistoryRange; from: number | undefined }>({ range: "all", from: undefined });
  return (
    // From `xl` the hero spans both rows of the side column and fills them — otherwise the
    // plot keeps its natural height and leaves a gap under the card whenever the side
    // column is the taller of the two. A `StaggerItem` rather than a wrapped `Card` because
    // that `xl:h-full` — and the row-span it fills — are the parent's business.
    <StaggerItem as={Card} className={cn("flex-1 gap-4 lg:gap-5 xl:h-full", CARD_FROM_LG, className)}>
      <div className="flex flex-col gap-3.5 lg:flex-row lg:items-start lg:justify-between lg:gap-4 lg:px-6">
        <div className="flex min-w-0 flex-col gap-2">
          <SectionLabel tone="accent" className="flex items-center gap-1.5">
            {t("dash.portfolioValue", "Portfolio value")}
            <TipAnchor anchor="dashboard.performance.portfolio-value" />
          </SectionLabel>
          {/* The skeleton is the figure's own line box — `leading-none` at 36px, 48px from `lg` — so it lands without a nudge. */}
          <ReadState read={holdings} skeleton={<Skeleton className="h-9 w-40 lg:h-12 lg:w-48" />}>
            {({ positions }) => <PortfolioValue {...summariseHoldings(positions)} format={usd} />}
          </ReadState>
        </div>
        {/* The kit's segmented control, as a `group` of `aria-pressed` buttons — a filter
            over one plot, not tabs over panels. Controlled, and a press on the active range
            (which the kit reports as "") is ignored: one range is always selected. */}
        <ToggleGroup
          role="group"
          aria-label={t("dash.rangeLabel", "Chart range")}
          value={span.range}
          onValueChange={(r) => isHistoryRange(r) && setSpan({ range: r, from: rangeFrom(r, Date.now()) })}
          className="grid w-full shrink-0 grid-cols-4 gap-0.5 rounded-lg border border-border bg-secondary p-1 lg:flex lg:w-fit"
        >
          {HISTORY_RANGES.map((r) => (
            <ToggleGroupItem
              key={r}
              value={r}
              className="h-9 rounded-md text-sm text-ink-soft first:rounded-md last:rounded-md hover:bg-transparent hover:text-ink data-[state=on]:bg-primary/15 data-[state=on]:font-semibold data-[state=on]:text-primary-ink lg:h-7 lg:px-3 lg:text-xs"
            >
              {rangeLabels(t)[r]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <CardContent className="flex flex-col gap-3 px-0 lg:gap-5 lg:px-6 xl:flex-1">
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 lg:order-2">
          {/* Each line reads off its own axis, so the legend names the unit beside the name. */}
          <Legend dot="bg-chart-3" label={t("dash.fundPerformance", "Fund performance")} unit="%" />
          <Legend dot="bg-chart-2" label={t("dash.yourParticipation", "Your participation")} unit="USDT" />
        </div>
        {/* The same failure is already said above, with its retry. */}
        {holdings.data === undefined && holdings.error !== null ? null : <PerfChart allocation={allocation} from={span.from} className="lg:order-1 xl:flex-1" />}
      </CardContent>
    </StaggerItem>
  );
}

function PortfolioValue({ value, allTimePct, format }: { value: Usdt; allTimePct: number | null; format: (value: Usdt) => string }) {
  const t = useT();
  const locale = useLocale();
  // Three tones, not two: a flat all-time return is neither a gain nor a loss, and an
  // upward arrow on "0.0%" claims a gain that did not happen — the one valence rule.
  const trend = valence(allTimePct ?? 0);
  return (
    <div className="flex flex-col items-start gap-2.5 lg:flex-row lg:items-center lg:gap-3.5">
      <p className="text-4xl font-semibold leading-none tabular-nums lg:text-5xl">
        <AnimatedNumber value={value} format={format} />
      </p>
      {allTimePct !== null && (
        <Badge tone={VALENCE_TONE[trend]} className="gap-1 rounded-full tabular-nums">
          {trend === "loss" ? <TrendingDown /> : trend === "gain" ? <TrendingUp /> : <Minus />}
          {t("dash.allTimeSuffix", "{pct} all-time", { pct: formatPct(allTimePct, locale) })}
          <TipAnchor anchor="dashboard.performance.all-time-return" />
        </Badge>
      )}
    </div>
  );
}

function Legend({ dot, label, unit }: { dot: string; label: string; unit: string }) {
  return (
    <span className="flex items-center gap-2 text-xs font-medium text-ink-soft">
      <span className={cn("size-2 rounded-full", dot)} />
      {label} ({unit})
    </span>
  );
}
