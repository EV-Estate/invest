"use client";

import { useLocale, useT } from "@evinvest/i18n/react";
import { useCallback } from "react";

import { summariseHoldings } from "@/entities/fund/lib/holdings";
import type { PositionList } from "@/shared/contracts";
import { formatSignedUsdt, formatUsdt, type Usdt } from "@/shared/lib/money";
import type { Read } from "@/shared/lib/resource";
import { StaggerItem } from "@/shared/ui/motion";
import { StatTile } from "@/shared/ui/stat-tile";
import { formatPct, valence } from "@/views/dashboard/lib/format";

/** The three figures of the portfolio. A failed read names no figure; the holdings block carries its retry. */
export function Totals({ holdings }: { holdings: Read<PositionList> }) {
  const t = useT();
  const locale = useLocale();
  // Bound once per locale: AnimatedNumber restarts its count whenever `format` changes identity.
  const usdt = useCallback((value: Usdt) => `${formatUsdt(value, locale)} USDT`, [locale]);
  const signedUsdt = useCallback((value: Usdt) => `${formatSignedUsdt(value, locale)} USDT`, [locale]);
  const held = holdings.data?.positions;
  const summary = held && summariseHoldings(held);
  const unavailable = held === undefined && holdings.error !== null;
  const allTime = summary?.allTimePct;

  return (
    <StaggerItem className="grid min-w-0 gap-3 wrap-anywhere sm:grid-cols-3 lg:grid-cols-1">
      <StatTile variant="box" label={t("dash.portfolioValue", "Portfolio value")} value={summary?.value ?? null} unavailable={unavailable} format={usdt} hint={allTime === undefined || allTime === null ? t("dash.hintAcrossPositions", "across all positions") : t("dash.allTimeSuffix", "{pct} all-time", { pct: formatPct(allTime, locale) })} tip="dashboard.performance.portfolio-value" />
      <StatTile variant="box" label={t("dash.unrealizedPnl", "Unrealized P&L")} value={summary?.pnl ?? null} unavailable={unavailable} format={signedUsdt} tone={valence(summary?.pnl ?? 0n)} hint={t("dash.hintAcrossPositions", "across all positions")} tip="dashboard.stats.unrealized-pnl" />
      <StatTile variant="box" label={t("dash.netContributed", "Net contributed")} value={summary?.netContributed ?? null} unavailable={unavailable} format={usdt} hint={t("dash.hintAtCostBasis", "at cost basis")} tip="dashboard.stats.net-invested" />
    </StaggerItem>
  );
}
