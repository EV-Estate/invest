"use client";

// What became of a deal: its receipt, its refusal, or that nobody knows yet, with the retry
// that finds out. The page draws it beside the forms and not in them, because a fund that
// takes no new deals has no form, and an earlier request still needs its answer.

import { useLocale, useT } from "@evinvest/i18n/react";
import { Clock, Hourglass, Sparkles, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@evinvest/uikit";

import type { Redemption, Subscription } from "@/shared/contracts";
import { subscriptionPhase } from "@/shared/contracts";
import { refusalText } from "@/shared/lib/api-client";
import { asUnits, asUsdt, fromWire } from "@/shared/lib/money";
import { Link } from "@/shared/ui/cabinet-link";
import { Panel, PanelPresence } from "@/shared/ui/motion-panel";
import { formatExactUsdt, formatUnits, formatUsdt, pluralCount } from "@/views/invest/lib/format";
import type { Deal } from "@/views/invest/lib/use-deal";
import { hasNotice, SubmissionNotice } from "@/views/invest/ui/submission-notice";

interface DealOutcomeProps<T> {
  deal: Deal<T>;
  /** Whether the form is on screen. It shows its own progress; without it the notice does. */
  formOpen: boolean;
}

export function SubscribeOutcome({ deal, formOpen }: DealOutcomeProps<Subscription>) {
  const t = useT();
  const locale = useLocale();
  const asked = deal.submission.pending && fromWire(deal.submission.pending.amount);
  return (
    <DealOutcome
      deal={deal}
      formOpen={formOpen}
      title={t("invest.subscribeFailed", "Subscription failed")}
      asked={asked === null ? null : t("invest.askedToInvest", "You asked to invest {amount} USDT.", { amount: formatExactUsdt(asUsdt(asked), locale) })}
      receipt={deal.done && <SubscriptionReceipt subscription={deal.done} />}
    />
  );
}

export function RedeemOutcome({ deal, formOpen }: DealOutcomeProps<Redemption>) {
  const t = useT();
  const locale = useLocale();
  const asked = deal.submission.pending && fromWire(deal.submission.pending.amount);
  return (
    <DealOutcome
      deal={deal}
      formOpen={formOpen}
      title={t("invest.redeemFailed", "Redemption failed")}
      asked={asked === null ? null : t("invest.askedToRedeem", "You asked to redeem {n, plural, one {{units} unit} other {{units} units}}.", { n: pluralCount(asUnits(asked)), units: formatUnits(asUnits(asked), locale) })}
      receipt={
        deal.done && (
          <Alert>
            <Clock className="size-4 text-accent-warn" />
            <RedemptionReceipt redemption={deal.done} />
          </Alert>
        )
      }
    />
  );
}

/** The receipt and the notice take the same slot and replace one another, so they share a
 *  presence boundary: a retry swaps them in place. */
function DealOutcome<T>({ deal, formOpen, title, asked, receipt }: DealOutcomeProps<T> & { title: string; asked: string | null; receipt: ReactNode }) {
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
          <SubmissionNotice title={title} asked={asked} submission={submission} onRetry={() => void deal.retry()} />
        </Panel>
      )}
    </PanelPresence>
  );
}

/** The subscription as the saga left it: minted, on its way, or refused with banking's reason. */
function SubscriptionReceipt({ subscription }: { subscription: Subscription }) {
  const t = useT();
  const locale = useLocale();
  const args = { n: pluralCount(subscription.units), units: formatUnits(subscription.units, locale), nav: formatUsdt(subscription.nav, locale) };
  const link = "rounded-sm font-medium text-primary-ink underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring";

  switch (subscriptionPhase(subscription.state)) {
    case "settled":
      return (
        <Alert>
          <Sparkles className="size-4 text-positive" />
          <AlertTitle>{t("invest.subscribeReceived", "Subscription received")}</AlertTitle>
          <AlertDescription>{t("invest.subscribeReceiptBody", "Minted {n, plural, one {{units} unit} other {{units} units}} at {nav} USDT NAV — your position updates shortly.", args)}</AlertDescription>
        </Alert>
      );
    case "pending":
      return (
        <Alert>
          <Hourglass className="size-4 text-accent-warn" />
          <AlertTitle>{t("invest.subscribePending", "Subscription pending")}</AlertTitle>
          <AlertDescription>{t("invest.subscribePendingBody", "Your cash is on hold. {n, plural, one {{units} unit} other {{units} units}} at {nav} USDT NAV are minted once it is captured — your position updates then.", args)}</AlertDescription>
        </Alert>
      );
    case "failed":
      return (
        <Alert tone="error">
          <TriangleAlert className="size-4" />
          <AlertTitle>{t("invest.subscribeFailed", "Subscription failed")}</AlertTitle>
          <AlertDescription className="space-y-1">
            <p>{refusalText(subscription.failure_reason, t) ?? t("invest.subscribeRefused", "The cash for this subscription was not taken, and nothing moved.")}</p>
            <p className="flex flex-wrap gap-x-3">
              <Link href="/wallet" className={link}>
                {t("invest.topUp", "Top up")}
              </Link>
              <Link href="/account" className={link}>
                {t("invest.cta.verify", "Verify to invest")}
              </Link>
            </p>
          </AlertDescription>
        </Alert>
      );
  }
}

function RedemptionReceipt({ redemption }: { redemption: Redemption }) {
  const t = useT();
  const locale = useLocale();
  const args = { n: pluralCount(redemption.units), units: formatUnits(redemption.units, locale) };
  if (redemption.state === "failed" || redemption.state === "cancelled") {
    return (
      <>
        <AlertTitle>{t("invest.redeemClosed", "Redemption not completed")}</AlertTitle>
        <AlertDescription>{refusalText(redemption.failure_reason, t) ?? t("invest.redeemClosedBody", "{n, plural, one {{units} unit is} other {{units} units are}} back in your holding.", args)}</AlertDescription>
      </>
    );
  }
  if (redemption.state === "completed" && redemption.cash !== null && redemption.nav !== null) {
    return (
      <>
        <AlertTitle>{t("invest.redeemCompleted", "Redemption completed")}</AlertTitle>
        <AlertDescription>{t("invest.redeemReceiptCompleted", "{n, plural, one {{units} unit} other {{units} units}} redeemed for {cash} USDT at {nav} USDT NAV.", { ...args, cash: formatUsdt(redemption.cash, locale), nav: formatUsdt(redemption.nav, locale) })}</AlertDescription>
      </>
    );
  }
  return (
    <>
      <AlertTitle>{t("invest.redeemQueued", "Redemption queued")}</AlertTitle>
      <AlertDescription>{t("invest.redeemReceiptQueued", "{n, plural, one {{units} unit} other {{units} units}} reserved — queued until the fund tops up, then priced at the settle NAV.", args)}</AlertDescription>
    </>
  );
}
