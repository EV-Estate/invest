"use client";

// `/statement` — the caller's subscriptions, redemptions and fees. Three lists and not one:
// a redemption carries no date on the wire, so the three cannot be put in one order.

import { useLocale, useT } from "@evinvest/i18n/react";
import { ToggleGroup, ToggleGroupItem } from "@evinvest/uikit";
import { useState } from "react";

import { fetchFeePage, fetchRedemptionsPage, fetchSubscriptionsPage } from "@/entities/fund/api/fund-client";
import { redemptionStatus, subscriptionStatus } from "@/entities/fund/lib/operation-status";
import { allocationsResource } from "@/entities/fund/model/fund-resource";
import { feePageResource, redemptionPageResource, subscriptionPageResource } from "@/entities/fund/model/statement-resource";
import type { FeeStatement, RedemptionList, SubscriptionList } from "@/shared/contracts";
import { refusalText } from "@/shared/lib/api-client";
import { formatUnits, formatUsdt } from "@/shared/lib/money";
import { useResource } from "@/shared/lib/resource";
import { StaggerItem } from "@/shared/ui/motion";
import { PageFrame } from "@/shared/ui/page-frame";
import { ResourceError } from "@/shared/ui/resource-error";
import { StatementList } from "@/views/statement/ui/statement-list";

const KINDS = ["subscriptions", "redemptions", "fees"] as const;
type Kind = (typeof KINDS)[number];
const isKind = (value: unknown): value is Kind => KINDS.some((kind) => kind === value);

export function StatementView() {
  const t = useT();
  const [kind, setKind] = useState<Kind>("subscriptions");
  const words: Record<Kind, string> = {
    subscriptions: t("statement.kind.subscriptions", "Subscriptions"),
    redemptions: t("statement.kind.redemptions", "Redemptions"),
    fees: t("statement.kind.fees", "Fees"),
  };
  return (
    <PageFrame title={t("nav.statement", "Statement")} description={t("statement.sub", "Your subscriptions, redemptions and fees, newest first.")}>
      <StaggerItem>
        <ToggleGroup
          role="group"
          aria-label={t("statement.kindLabel", "Entry type")}
          variant="outline"
          size="sm"
          className="max-w-full flex-wrap"
          value={kind}
          // The kit reports a press on the active item as "": one list is always shown.
          onValueChange={(next) => isKind(next) && setKind(next)}
        >
          {KINDS.map((id) => (
            <ToggleGroupItem key={id} value={id} className="max-md:h-11">
              {words[id]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </StaggerItem>
      <FundNamesUnread />
      <StaggerItem className="min-w-0">
        {kind === "subscriptions" ? <Subscriptions /> : kind === "redemptions" ? <Redemptions /> : <Fees />}
      </StaggerItem>
    </PageFrame>
  );
}

function FundNamesUnread() {
  const t = useT();
  const catalog = useResource(allocationsResource);
  if (catalog.data !== undefined || catalog.error === null) return null;
  return (
    <StaggerItem>
      <ResourceError message={t("dash.namesUnread", "The fund names did not load, so funds are shown by their codes.")} onRetry={() => void catalog.refresh()} retrying={catalog.isValidating} />
    </StaggerItem>
  );
}

/** The product's name, or its slug while the catalog has not answered or no longer lists it. */
function useFundTitle() {
  const catalog = useResource(allocationsResource).data?.allocations;
  return (service: string) => catalog?.find((a) => a.service === service)?.title ?? service;
}

function Subscriptions() {
  const t = useT();
  const locale = useLocale();
  const fund = useFundTitle();
  const entriesOf = (page: SubscriptionList) =>
    page.subscriptions.map((s) => ({
      id: s.id,
      at: s.created_at,
      fund: fund(s.service),
      units: formatUnits(s.units, locale),
      cash: `${formatUsdt(s.cash, locale)} USDT`,
      status: subscriptionStatus(s.state),
      note: s.failure_reason === "" ? null : refusalText(s.failure_reason, t),
    }));
  return <StatementList read={useResource(subscriptionPageResource)} fetchPage={fetchSubscriptionsPage} entriesOf={entriesOf} dated empty={{ title: t("statement.empty.subscriptions", "No subscriptions yet"), description: t("statement.empty.subscriptionsHint", "What you buy shows here.") }} />;
}

function Redemptions() {
  const t = useT();
  const locale = useLocale();
  const fund = useFundTitle();
  const entriesOf = (page: RedemptionList) =>
    page.redemptions.map((r) => ({
      id: r.id,
      fund: fund(r.service),
      units: formatUnits(r.units, locale),
      cash: r.cash === null ? "—" : `${formatUsdt(r.cash, locale)} USDT`,
      status: redemptionStatus(r.state),
      note: r.failure_reason === "" ? (r.state === "queued" ? t("invest.reservedPricedAtSettle", "reserved, priced at settle") : null) : refusalText(r.failure_reason, t),
    }));
  return <StatementList read={useResource(redemptionPageResource)} fetchPage={fetchRedemptionsPage} entriesOf={entriesOf} dated={false} empty={{ title: t("statement.empty.redemptions", "No redemptions yet"), description: t("statement.empty.redemptionsHint", "What you redeem shows here.") }} />;
}

function Fees() {
  const t = useT();
  const locale = useLocale();
  const fund = useFundTitle();
  const entriesOf = (page: FeeStatement) =>
    page.assessments.map((a) => ({
      id: a.id,
      at: a.assessed_at,
      fund: fund(a.service),
      units: formatUnits(a.charged_units, locale),
      // A fee is taken by clawing units back; `charged_cash` is what those were worth then.
      cash: a.charged_units > 0n ? t("statement.inUnits", "In units") : "—",
      status: "settled" as const,
      note:
        [
          a.charged_units > 0n ? t("statement.feeValue", "Worth {amount} USDT at the NAV of the charge.", { amount: formatUsdt(a.charged_cash, locale) }) : null,
          a.debt_carried > 0n ? t("statement.carried", "{amount} USDT carried forward", { amount: formatUsdt(a.debt_carried, locale) }) : null,
        ]
          .filter((line) => line !== null)
          .join(" · ") || null,
    }));
  return <StatementList read={useResource(feePageResource)} fetchPage={fetchFeePage} entriesOf={entriesOf} dated empty={{ title: t("statement.empty.fees", "No fees yet"), description: t("statement.empty.feesHint", "Fees are taken in units and listed here.") }} />;
}
