"use client";

// The whole holding in one band, above the catalog on `/invest`.
//
// Deliberately a single row rather than the two cards it replaced: those were laid out
// side by side with `h-full`, so the shorter one stretched to the taller one's height and
// spent the difference on nothing. Here each block is only as tall as its content and the
// rules between them carry the grouping.

import { useLocale, useT } from "@evinvest/i18n/react";
import { Wallet } from "lucide-react";

import { Button, Card, CardContent } from "@evinvest/uikit";

import type { HoldingsSummary } from "@/entities/fund/lib/holdings";
import type { RedemptionList } from "@/shared/contracts";
import { cn } from "@/shared/lib/cn";
import { formatPct } from "@/shared/lib/money";
import type { Read } from "@/shared/lib/resource";
import { Link } from "@/shared/ui/cabinet-link";
import { StaggerItem } from "@/shared/ui/motion";
import { ReadFigure } from "@/shared/ui/read-state";
import { SectionLabel } from "@/shared/ui/page-frame";
import { formatSignedUsdt, formatUsdt, valence } from "@/views/invest/lib/format";

export function PortfolioBand({ holdings, funds, queued }: { holdings: HoldingsSummary; funds: number; queued: Read<RedemptionList> }) {
  const t = useT();
  const locale = useLocale();
  const { value, pnl, netContributed, allTimePct } = holdings;
  const trend = valence(pnl);
  return (
    <StaggerItem as={Card}>
      {/* The stacking lives on `max-md:`, not on a `md:` override of a base utility.
          `.flex-col` and `.md\:flex-row` have identical specificity — a media query adds
          none — so whichever Tailwind emits last wins at every width, and it emits the
          base utility last. `md:flex-row` therefore silently lost to `flex-col` and this
          band rendered as a centred column on the desktop it was designed for. Phrased
          this way the desktop state is the unclassed default and nothing competes. */}
      <CardContent className="flex py-5 max-md:flex-col max-md:gap-6 md:items-center">
        <div className="space-y-1.5 md:flex-1">
          <SectionLabel tone="accent">{t("invest.investedValue", "Invested value")}</SectionLabel>
          <div className="flex flex-wrap items-baseline gap-2.5">
            <span className="text-3xl font-semibold leading-none tabular-nums">{formatUsdt(value, locale)}</span>
            <span className="text-sm text-ink-soft">USDT</span>
            {trend !== "flat" && (
              <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums", trend === "loss" ? "bg-accent-error/15 text-accent-error" : "bg-positive/15 text-positive")}>
                {formatSignedUsdt(pnl, locale)}
                {allTimePct !== null && ` · ${formatPct(allTimePct, locale)}`}
              </span>
            )}
          </div>
          <p className="text-xs text-ink-soft">{funds === 0 ? t("invest.noUnitsHeld", "You hold no units yet.") : t("invest.acrossFunds", "{n, plural, one {Across # fund} other {Across # funds}}", { n: funds })}</p>
        </div>

        <div className="flex flex-wrap gap-8 md:border-l md:border-border md:px-7">
          <BandStat label={t("invest.costBasis", "Cost basis")} value={`${formatUsdt(netContributed, locale)} USDT`} />
          <BandStat label={t("invest.fundsHeld", "Funds held")} value={String(funds)} />
          <BandStat label={t("invest.awaitingSettlement", "Awaiting settlement")} value={<ReadFigure read={queued}>{(list) => <Queued count={list.redemptions.filter((r) => r.state === "queued").length} />}</ReadFigure>} />
        </div>

        {/* No balance figure: cash is banking's and is shown by its wallet element, the
            one surface that reads it. */}
        <div className="md:border-l md:border-border md:pl-7">
          <Button asChild type="button" variant="outline" size="sm">
            <Link href="/wallet">
              <Wallet className="size-3.5" /> {t("invest.topUp", "Top up")}
            </Link>
          </Button>
        </div>
      </CardContent>
    </StaggerItem>
  );
}

function Queued({ count }: { count: number }) {
  const t = useT();
  if (count === 0) return <>{t("ui.none", "None")}</>;
  return <span className="text-accent-warn">{t("admin.valuation.queuedCount", "{n, plural, one {# queued} other {# queued}}", { n: count })}</span>;
}

function BandStat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-ink-soft">{label}</p>
      <p className="text-sm font-semibold tabular-nums">{value}</p>
    </div>
  );
}
