"use client";

// Subscriptions and redemptions that have not ended yet.

import { useLocale, useT } from "@evinvest/i18n/react";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle, Skeleton } from "@evinvest/uikit";

import { isOpenStatus, redemptionStatus, subscriptionStatus } from "@/entities/fund/lib/operation-status";
import { redemptionsResource, subscriptionsResource } from "@/entities/fund/model/fund-resource";
import { OperationStatusBadge } from "@/entities/fund/ui/operation-status-badge";
import type { RedemptionList, SubscriptionList } from "@/shared/contracts";
import { formatUnits, formatUsdt, pluralCount } from "@/shared/lib/money";
import { bothReads, useResource } from "@/shared/lib/resource";
import { Link } from "@/shared/ui/cabinet-link";
import { Panel } from "@/shared/ui/panel";
import { ReadState } from "@/shared/ui/read-state";

export function PendingPanel({ titleOf }: { titleOf: (service: string) => string }) {
  const t = useT();
  const reads = bothReads(useResource(subscriptionsResource), useResource(redemptionsResource));
  return (
    <Panel
      title={t("dash.pending", "Pending operations")}
      action={
        <Link href="/statement" className="inline-flex min-h-11 items-center rounded-control text-sm font-medium text-primary-ink underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring lg:min-h-0">
          {t("nav.statement", "Statement")}
        </Link>
      }
    >
      <ReadState read={reads} skeleton={<Skeleton className="h-16 w-full" />}>
        {([subscriptions, redemptions]) => <Pending subscriptions={subscriptions} redemptions={redemptions} titleOf={titleOf} />}
      </ReadState>
    </Panel>
  );
}

function Pending({ subscriptions, redemptions, titleOf }: { subscriptions: SubscriptionList; redemptions: RedemptionList; titleOf: (service: string) => string }) {
  const t = useT();
  const locale = useLocale();
  const open = [
    ...subscriptions.subscriptions.map((s) => ({ id: s.id, status: subscriptionStatus(s.state), title: t("dash.pendingSubscription", "Subscription · {fund}", { fund: titleOf(s.service) }), detail: `${formatUsdt(s.cash, locale)} USDT · ${t("dash.pendingSubscriptionHint", "Cash is on hold. Units are being minted.")}` })),
    ...redemptions.redemptions.map((r) => ({ id: r.id, status: redemptionStatus(r.state), title: t("dash.pendingRedemption", "Redemption · {fund}", { fund: titleOf(r.service) }), detail: `${t("dash.unitsAmount", "{n, plural, one {{units} unit} other {{units} units}}", { n: pluralCount(r.units), units: formatUnits(r.units, locale) })} · ${t("dash.pendingRedemptionHint", "Units are reserved. Cash is priced when it settles.")}` })),
  ].filter((row) => isOpenStatus(row.status));

  if (open.length === 0) return <p className="text-sm text-ink-soft">{t("dash.nothingPending", "Nothing pending. Subscriptions and redemptions in flight show here.")}</p>;
  return (
    <ItemGroup className="gap-2">
      {open.map((row) => (
        <Item key={row.id} variant="outline" size="sm">
          <ItemContent className="min-w-0">
            <ItemTitle className="wrap-anywhere">{row.title}</ItemTitle>
            <ItemDescription className="line-clamp-none tabular-nums wrap-anywhere">{row.detail}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <OperationStatusBadge status={row.status} />
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
}
