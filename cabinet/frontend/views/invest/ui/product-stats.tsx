"use client";

// The figures at the top of `/invest/[service]`: a holder's position, or — for a caller
// with no units — the price alone. Beside the way back to the list, which every state of
// the page (found, not found, loading) draws the same.

import { useLocale, useT } from "@evinvest/i18n/react";
import { ArrowLeft, Minus, TrendingDown, TrendingUp, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { Card, CardContent, Skeleton } from "@evinvest/uikit";

import { ownedUnits } from "@/entities/fund/lib/holdings";
import type { Read } from "@/shared/lib/resource";
import type { FundNav, Position } from "@/shared/contracts";
import { TipAnchor } from "@/shared/tips";
import { Link } from "@/shared/ui/cabinet-link";
import { PageFrame } from "@/shared/ui/page-frame";
import { StatTile } from "@/shared/ui/stat-tile";
import { isNotFound } from "@/views/invest/lib/product";
import { ReadFigure } from "@/shared/ui/read-state";
import { ResourceError } from "@/shared/ui/resource-error";
import { formatMoment } from "@/shared/lib/datetime";
import { useTimeZone } from "@/shared/lib/time-zone";
import { formatSignedUsdt, formatUnits, formatUsdt, valence } from "@/views/invest/lib/format";

export function BackLink() {
  const t = useT();
  return (
    <Link href="/invest" className="inline-flex items-center gap-1.5 rounded-sm text-sm text-ink-soft outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ring">
      <ArrowLeft className="size-4" />
      {t("invest.allProducts", "All products")}
    </Link>
  );
}

export function HoldingStats({ position }: { position: Position }) {
  const t = useT();
  const locale = useLocale();
  // Three tones, not two: a flat P&L is neither a gain nor a loss, and an upward arrow on
  // "0.00" claims a gain that did not happen — the same rule as the dashboard's badge.
  const trend = valence(position.pnl);
  const zone = useTimeZone();
  const marked = position.nav_as_of === "0" ? undefined : t("invest.facts.markedOn", "Marked {date}", { date: formatMoment(position.nav_as_of, locale, zone) });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <StatTile variant="box" label={t("invest.units", "Units")} value={formatUnits(ownedUnits(position), locale)}
        hint={position.units_in_orders > 0n ? t("invest.unitsInOrders", "{units} held by open orders and redemptions", { units: formatUnits(position.units_in_orders, locale) }) : undefined} tip="invest.position.units" />
      <StatTile variant="box" label={t("invest.nav", "NAV")} value={`${formatUsdt(position.nav, locale)} USDT`} hint={marked} tip="invest.position.nav" />
      <StatTile variant="box" label={t("invest.value", "Value")} value={`${formatUsdt(position.value, locale)} USDT`} emphasis tip="invest.position.value" />
      <StatTile
        variant="box"
        label={t("invest.pnl", "P&L")}
        value={`${formatSignedUsdt(position.pnl, locale)} USDT`}
        tip="invest.position.pnl"
        emphasis
        tone={trend}
        icon={trend === "loss" ? <TrendingDown className="size-3.5" /> : trend === "gain" ? <TrendingUp className="size-3.5" /> : <Minus className="size-3.5" />}
      />
    </div>
  );
}

/** A product the caller holds nothing in: the price is all there is to show. */
export function PriceOnly({ nav, unmarked }: { nav: Read<FundNav>; unmarked: boolean }) {
  const t = useT();
  const locale = useLocale();
  const zone = useTimeZone();
  const postedAt = nav.data?.posted_at;
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-4 py-6">
        <div className="space-y-1">
          {/* The same label the holding tiles wear, so the slot reads the same whether or not the caller holds units. */}
          <p className="flex items-center gap-1.5 text-xs font-medium text-ink-soft">
            {t("invest.navPerUnit", "NAV / unit")}
            <TipAnchor anchor="invest.position.nav" />
          </p>
          <p className="text-2xl font-semibold tabular-nums"><ReadFigure read={nav} skeletonClass="h-7 w-32">{(mark) => `${formatUsdt(mark.nav, locale)} USDT`}</ReadFigure></p>
          {postedAt !== undefined && postedAt !== "0" && <p className="text-xs text-ink-soft">{t("invest.facts.markedOn", "Marked {date}", { date: formatMoment(postedAt, locale, zone) })}</p>}
        </div>
        <p className="max-w-sm text-sm text-ink-soft">{(unmarked ? t("invest.notYetValuedHint", "Not yet valued — the first subscription prices at 1.0.") : t("invest.noUnitsInFund", "You hold no units in this fund yet."))}</p>
      </CardContent>
    </Card>
  );
}

export function ProductLoading({ entrance }: { entrance?: boolean }) {
  return (
    <PageFrame width="content" entrance={entrance}>
      <Skeleton className="h-10 w-64" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-32 w-full" />
    </PageFrame>
  );
}

/** No such product for this caller — the hub's answer, never a read that failed. */
export function ProductMissing({ service, children }: { service: string; children: ReactNode }) {
  const t = useT();
  return (
    <PageFrame width="content">
      <BackLink />
      {children}
      <Card>
        <CardContent className="flex flex-col items-center gap-2 py-16 text-center text-ink-soft">
          <TriangleAlert className="size-6" />
          <p className="text-sm">{t("invest.notRegistered", "No fund is registered as “{service}”.", { service })}</p>
          <p className="max-w-sm text-xs">{t("invest.notRegisteredHint", "Nothing is registered under this name. If you followed a link here, the product may never have been opened.")}</p>
        </CardContent>
      </Card>
    </PageFrame>
  );
}
/** Nobody could say what this product is to the caller. Neither "closed" nor "not registered". */
export function ProductUnread({ reads, children }: { reads: readonly Read<unknown>[]; children?: ReactNode }) {
  const failed = reads.filter((read) => read.data === undefined && read.error !== null && !isNotFound(read.error));
  return (
    <PageFrame width="content">
      <BackLink />
      {children}
      <ResourceError error={failed[0]?.error} onRetry={() => void Promise.all(failed.map((read) => read.refresh()))} retrying={failed.some((read) => read.isValidating)} />
    </PageFrame>
  );
}
