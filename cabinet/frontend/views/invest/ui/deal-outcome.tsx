"use client";

// What became of a deal: its receipt, its refusal, or that nobody knows yet, with the retry
// that finds out. The page draws it beside the forms and not in them, because a fund that
// takes no new deals has no form, and an earlier request still needs its answer.
// A receipt follows the record as the list reads it, so its status moves with the request.

import { useLocale, useT } from "@evinvest/i18n/react";
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle, Button } from "@evinvest/uikit";

import { redemptionStatus, subscriptionStatus } from "@/entities/fund/lib/operation-status";
import { redemptionsResource, subscriptionsResource } from "@/entities/fund/model/fund-resource";
import { OperationStatusBadge } from "@/entities/fund/ui/operation-status-badge";
import { FundAccount } from "@/features/product-account";
import type { Redemption, Subscription } from "@/shared/contracts";
import { subscriptionPhase } from "@/shared/contracts";
import { refusalText } from "@/shared/lib/api-client";
import { asUnits, asUsdt, fromWire } from "@/shared/lib/money";
import { useResource } from "@/shared/lib/resource";
import { Link } from "@/shared/ui/cabinet-link";
import { Panel, PanelPresence } from "@/shared/ui/motion-panel";
import { formatExactUnits, formatExactUsdt, formatUnits, formatUsdt, pluralCount } from "@/views/invest/lib/format";
import type { Deal } from "@/views/invest/lib/use-deal";
import { ReceiptCard } from "@/views/invest/ui/receipt-card";
import { RedemptionSteps } from "@/views/invest/ui/redemption-steps";
import { hasNotice, SubmissionNotice } from "@/views/invest/ui/submission-notice";

interface DealOutcomeProps<T> {
  service: string;
  deal: Deal<T>;
  /** Whether the form is on screen. It shows its own progress; without it the notice does. */
  formOpen: boolean;
}

export function SubscribeOutcome({ service, deal, formOpen }: DealOutcomeProps<Subscription>) {
  const t = useT();
  const locale = useLocale();
  const asked = deal.submission.pending && fromWire(deal.submission.pending.amount);
  return (
    <DealOutcome
      service={service}
      deal={deal}
      formOpen={formOpen}
      title={t("invest.subscribeFailed", "Subscription failed")}
      asked={asked === null ? null : t("invest.askedToInvest", "You asked to invest {amount} USDT.", { amount: formatExactUsdt(asUsdt(asked), locale) })}
      receipt={deal.done && <SubscriptionReceipt service={service} done={deal.done} onDone={deal.dismiss} />}
    />
  );
}

export function RedeemOutcome({ service, deal, formOpen }: DealOutcomeProps<Redemption>) {
  const t = useT();
  const locale = useLocale();
  const asked = deal.submission.pending && fromWire(deal.submission.pending.amount);
  return (
    <DealOutcome
      service={service}
      deal={deal}
      formOpen={formOpen}
      title={t("invest.redeemFailed", "Redemption failed")}
      asked={asked === null ? null : t("invest.askedToRedeem", "You asked to redeem {n, plural, one {{units} unit} other {{units} units}}.", { n: pluralCount(asUnits(asked)), units: formatUnits(asUnits(asked), locale) })}
      receipt={deal.done && <RedemptionReceipt done={deal.done} onDone={deal.dismiss} />}
    />
  );
}

/** The receipt and the notice take the same slot and replace one another, so they share a
 *  presence boundary: a retry swaps them in place. */
function DealOutcome<T>({ service, deal, formOpen, title, asked, receipt }: DealOutcomeProps<T> & { title: string; asked: string | null; receipt: ReactNode }) {
  const { submission } = deal;
  return (
    <PanelPresence>
      {receipt && (
        <Panel key="receipt" from="bottom">
          {receipt}
        </Panel>
      )}
      {(hasNotice(submission) || (submission.submitting && !formOpen)) && (
        <Panel key="notice" from="bottom">
          <SubmissionNotice service={service} title={title} asked={asked} submission={submission} onRetry={() => void deal.retry()} />
        </Panel>
      )}
    </PanelPresence>
  );
}

/** The subscription as the saga left it: minted, on its way, or refused with banking's reason. */
function SubscriptionReceipt({ service, done, onDone }: { service: string; done: Subscription; onDone: () => void }) {
  const t = useT();
  const locale = useLocale();
  const subscription = useResource(subscriptionsResource).data?.subscriptions.find((s) => s.id === done.id) ?? done;
  const phase = subscriptionPhase(subscription.state);
  const args = { n: pluralCount(subscription.units), units: formatUnits(subscription.units, locale), nav: formatUsdt(subscription.nav, locale) };
  const link = "rounded-sm font-medium text-primary-ink underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring";

  if (phase === "failed") {
    return (
      <Alert tone="error">
        <TriangleAlert className="size-4" />
        <AlertTitle>{t("invest.subscribeFailed", "Subscription failed")}</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>{refusalText(subscription.failure_reason, t) ?? t("invest.subscribeRefused", "The cash for this subscription was not taken, and nothing moved.")}</p>
          <p className="flex flex-wrap gap-x-3">
            <Link href="/account" className={link}>
              {t("invest.cta.verify", "Verify to invest")}
            </Link>
          </p>
          {subscription.failure_reason === "insufficient_funds" && <FundAccount service={service} />}
          <Button type="button" variant="outline" size="sm" onClick={onDone}>
            {t("invest.receipt.newOrder", "New order")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <ReceiptCard
      title={phase === "settled" ? t("invest.subscribeReceived", "Subscription received") : t("invest.subscribePending", "Subscription pending")}
      description={
        phase === "settled"
          ? t("invest.subscribeReceiptBody", "Minted {n, plural, one {{units} unit} other {{units} units}} at {nav} USDT NAV — your position updates shortly.", args)
          : t("invest.subscribePendingBody", "Your cash is on hold. {n, plural, one {{units} unit at {nav} USDT NAV is} other {{units} units at {nav} USDT NAV are}} minted once it is captured — your position updates then.", args)
      }
      status={<OperationStatusBadge status={subscriptionStatus(subscription.state)} />}
      rows={[
        { label: t("invest.receipt.cash", "Cash"), value: `${formatExactUsdt(subscription.cash, locale)} USDT` },
        { label: t("invest.receipt.units", "Units"), value: formatExactUnits(subscription.units, locale) },
      ]}
      reference={subscription.id}
      onDone={onDone}
    />
  );
}

function RedemptionReceipt({ done, onDone }: { done: Redemption; onDone: () => void }) {
  const t = useT();
  const locale = useLocale();
  const redemption = useResource(redemptionsResource).data?.redemptions.find((r) => r.id === done.id) ?? done;
  const status = redemptionStatus(redemption.state);
  const args = { n: pluralCount(redemption.units), units: formatUnits(redemption.units, locale) };
  let title = t("invest.redeemQueued", "Redemption queued");
  let description = t("invest.redeemReceiptQueued", "{n, plural, one {{units} unit} other {{units} units}} reserved — queued until the fund tops up, then priced at the settle NAV.", args);
  if (status === "failed" || status === "cancelled") {
    title = t("invest.redeemClosed", "Redemption not completed");
    description = refusalText(redemption.failure_reason, t) ?? t("invest.redeemClosedBody", "{n, plural, one {{units} unit is} other {{units} units are}} back in your holding.", args);
  } else if (status === "settled" && redemption.cash !== null && redemption.nav !== null) {
    title = t("invest.redeemCompleted", "Redemption completed");
    description = t("invest.redeemReceiptCompleted", "{n, plural, one {{units} unit} other {{units} units}} redeemed for {cash} USDT at {nav} USDT NAV.", { ...args, cash: formatUsdt(redemption.cash, locale), nav: formatUsdt(redemption.nav, locale) });
  }
  return (
    <ReceiptCard
      title={title}
      description={description}
      status={
        <>
          <OperationStatusBadge status={status} />
          <RedemptionSteps status={status} />
        </>
      }
      rows={[
        { label: t("invest.receipt.units", "Units"), value: formatExactUnits(redemption.units, locale) },
        ...(redemption.cash === null ? [] : [{ label: t("invest.receipt.cash", "Cash"), value: `${formatExactUsdt(redemption.cash, locale)} USDT` }]),
      ]}
      reference={redemption.id}
      onDone={onDone}
    />
  );
}
