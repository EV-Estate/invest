"use client";

// The caller's holdings, one row per allocation (#245: per allocation, never "the fund").
// A table from `lg`, a list below it: the same figures at both.

import { useLocale, useT } from "@evinvest/i18n/react";
import { PieChart } from "lucide-react";

import { Button, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, ListRow, ListRows, Skeleton, Table, TableBody, TableCard, TableCell, TableHead, TableHeader, TableRow } from "@evinvest/uikit";

import { ownedUnits } from "@/entities/fund/lib/holdings";
import type { Position, PositionList } from "@/shared/contracts";
import { cn } from "@/shared/lib/cn";
import { formatPlainPct, formatSignedUsdt, formatUnits, formatUsdt, ratioPct, valenceClass } from "@/shared/lib/money";
import type { Read } from "@/shared/lib/resource";
import { TipAnchor } from "@/shared/tips";
import { Link } from "@/shared/ui/cabinet-link";
import { Panel } from "@/shared/ui/panel";
import { ReadState } from "@/shared/ui/read-state";
import { EMPTY_BOX } from "@/views/dashboard/lib/chrome";

const productHref = (service: string): `/invest/${string}` => `/invest/${encodeURIComponent(service)}`;
const PRODUCT_LINK = "rounded-sm font-medium text-primary-ink underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";

interface RowProps {
  positions: Position[];
  titleOf: (service: string) => string;
}

export function HoldingsPanel({ holdings, titleOf }: { holdings: Read<PositionList>; titleOf: RowProps["titleOf"] }) {
  const t = useT();
  return (
    <Panel
      title={
        <>
          {t("dash.holdings", "Holdings")}
          <TipAnchor anchor="dashboard.invested.allocation" />
        </>
      }
    >
      <ReadState read={holdings} skeleton={<Skeleton className="h-24 w-full" />} empty={{ when: ({ positions }) => positions.length === 0, show: <NothingInvested /> }}>
        {({ positions }) => (
          <>
            <HoldingsTable positions={positions} titleOf={titleOf} />
            <HoldingsList positions={positions} titleOf={titleOf} />
          </>
        )}
      </ReadState>
    </Panel>
  );
}

const share = (value: Position["value"], positions: Position[]) => ratioPct(value, positions.reduce((sum, p) => sum + p.value, 0n)) ?? 0;

function HoldingsTable({ positions, titleOf }: RowProps) {
  const t = useT();
  const locale = useLocale();
  return (
    <TableCard className="hidden overflow-x-auto lg:block">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("dash.fund", "Fund")}</TableHead>
            <TableHead align="end">{t("dash.freeUnits", "Free units")}</TableHead>
            <TableHead align="end">{t("dash.committedUnits", "In orders and redemptions")}</TableHead>
            <TableHead align="end">{t("dash.valueUsdt", "Value, USDT")}</TableHead>
            <TableHead align="end">{t("invest.pnl", "P&L")}</TableHead>
            <TableHead align="end">{t("dash.share", "Share")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {positions.map((p) => (
            <TableRow key={p.service}>
              <TableCell>
                <Link href={productHref(p.service)} className={PRODUCT_LINK}>
                  {titleOf(p.service)}
                </Link>
              </TableCell>
              <TableCell align="end" className="tabular-nums">
                {formatUnits(p.units_free, locale)}
              </TableCell>
              <TableCell align="end" className="tabular-nums">
                {formatUnits(p.units_in_orders, locale)}
              </TableCell>
              <TableCell align="end" className="tabular-nums">
                {formatUsdt(p.value, locale)}
              </TableCell>
              <TableCell align="end" className={cn("tabular-nums", valenceClass(p.pnl))}>
                {formatSignedUsdt(p.pnl, locale)} USDT
              </TableCell>
              <TableCell align="end" className="tabular-nums">
                {formatPlainPct(share(p.value, positions), locale)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}

function HoldingsList({ positions, titleOf }: RowProps) {
  const t = useT();
  const locale = useLocale();
  return (
    <ListRows variant="card" className="lg:hidden">
      {positions.map((p) => (
        <ListRow key={p.service}>
          <Link href={productHref(p.service)} className="flex min-w-0 flex-1 flex-col gap-1 rounded-sm outline-none wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring">
            <span className="flex items-baseline justify-between gap-3">
              <span className="font-medium text-primary-ink">{titleOf(p.service)}</span>
              <span className="tabular-nums">{formatUsdt(p.value, locale)} USDT</span>
            </span>
            <span className={cn("text-xs tabular-nums", valenceClass(p.pnl))}>
              {t("invest.pnl", "P&L")} {formatSignedUsdt(p.pnl, locale)} USDT
            </span>
            <span className="text-xs tabular-nums text-ink-soft">
              {t("dash.holdingUnits", "{units} units: {free} free, {committed} in orders and redemptions", { units: formatUnits(ownedUnits(p), locale), free: formatUnits(p.units_free, locale), committed: formatUnits(p.units_in_orders, locale) })}
            </span>
          </Link>
        </ListRow>
      ))}
    </ListRows>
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
        <EmptyDescription>{t("dash.holdingsEmptyHint", "Units you buy show here.")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild variant="outline">
          <Link href="/invest">{t("dash.browseStrategies", "Browse strategies")}</Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
