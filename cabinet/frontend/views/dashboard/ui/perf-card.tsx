"use client";

// One allocation's history over a chosen range: the range switch, the legend and the plot.

import { useT } from "@evinvest/i18n/react";
import type { Translate } from "@evinvest/i18n";
import { ToggleGroup, ToggleGroupItem } from "@evinvest/uikit";
import { useState } from "react";

import { HISTORY_RANGES, type HistoryRange, isHistoryRange, rangeFrom } from "@/entities/fund/lib/nav-series";
import type { PositionList } from "@/shared/contracts";
import { cn } from "@/shared/lib/cn";
import type { Read } from "@/shared/lib/resource";
import { Panel } from "@/shared/ui/panel";
import { PerfChart } from "@/views/dashboard/ui/perf-chart";

// i18n-max: 4 — four equal columns of a segmented control on mobile.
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
}

export function PerfCard({ holdings, allocation }: PerfCardProps) {
  const t = useT();
  // The window's lower bound is fixed when the range is picked, not derived on every
  // render: the clock is read in the click handler, and "all" — the initial range — needs
  // no clock at all.
  const [span, setSpan] = useState<{ range: HistoryRange; from: number | undefined }>({ range: "all", from: undefined });
  return (
    <Panel title={t("dash.valueHistory", "Value history")}>
      {/* The kit's segmented control, as a `group` of `aria-pressed` buttons — a filter
          over one plot, not tabs over panels. Controlled, and a press on the active range
          (which the kit reports as "") is ignored: one range is always selected. */}
      <ToggleGroup
        role="group"
        aria-label={t("dash.rangeLabel", "Chart range")}
        variant="outline"
        size="sm"
        value={span.range}
        onValueChange={(r) => isHistoryRange(r) && setSpan({ range: r, from: rangeFrom(r, Date.now()) })}
        className="w-full lg:w-fit lg:self-end"
      >
        {HISTORY_RANGES.map((r) => (
          <ToggleGroupItem key={r} value={r} className="h-11 flex-1 text-xs lg:h-8 lg:flex-none lg:px-3">
            {rangeLabels(t)[r]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {/* The same failure is already said below, with its retry. */}
      {holdings.data === undefined && holdings.error !== null ? (
        <p className="text-sm text-ink-soft">{t("dash.historyNeedsHoldings", "The history shows once your holdings load.")}</p>
      ) : (
        <PerfChart allocation={allocation} from={span.from} />
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {/* Each line reads off its own axis, so the legend names the unit beside the name. */}
        <Legend dot="bg-chart-3" label={t("dash.fundPerformance", "Fund performance")} unit="%" />
        <Legend dot="bg-chart-2" label={t("dash.yourParticipation", "Your participation")} unit="USDT" />
      </div>
    </Panel>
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
