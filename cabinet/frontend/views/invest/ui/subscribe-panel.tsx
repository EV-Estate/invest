"use client";

// The subscribe form and its review step. One implementation, so a subscription behaves
// identically wherever it is initiated from.
//
// No `onDone`: `submitSubscribe` names what it moved (see `entities/fund/model/fund-resource`),
// so the page around this — and the portfolio — refreshes itself. What became of the
// subscription is the page's to show (`./deal-outcome`).
//
// A subscription is a saga across banking's cash and invest's units: the answer is usually
// `reserved` — banking holds the cash, the units are minted when the relay captures it — so
// the receipt says pending, not minted. A refusal of banking's arrives as an error with its
// code; a retry of an earlier intent can also answer with a subscription that has failed since.

import { useLocale, useT } from "@evinvest/i18n/react";
import { Button } from "@evinvest/uikit";
import { useState } from "react";

import { shortfall } from "@/entities/account/lib/shortfall";
import { accountResource } from "@/entities/account/model/account-resource";
import type { FundNav, Subscription } from "@/shared/contracts";
import { type Nav, pluralCount, toWire } from "@/shared/lib/money";
import { useResource } from "@/shared/lib/resource";
import { formatExactUsdt, formatUnits, formatUsdt } from "@/views/invest/lib/format";
import { checkSubscribe, submittable } from "@/views/invest/lib/subscribe-check";
import type { Deal } from "@/views/invest/lib/use-deal";
import { OrderReview } from "@/views/invest/ui/order-review";
import { SubscribeField } from "@/views/invest/ui/subscribe-field";

export function SubscribePanel({ deal, fund, nav, blocked }: { deal: Deal<Subscription>; fund: string; nav: FundNav; blocked: boolean }) {
  const t = useT();
  const locale = useLocale();
  const { amount, submission } = deal;
  const check = checkSubscribe({ amount, nav });
  const cash = submittable(check);
  const short = shortfall(useResource(accountResource, nav.service).data, cash);
  /** The price the reader reviewed at; `null` while the form is up. */
  const [reviewed, setReviewed] = useState<Nav | null>(null);
  /** The form came back from its review step: the button that opened it takes the focus. */
  const [returned, setReturned] = useState(false);
  const closeReview = () => {
    setReviewed(null);
    setReturned(true);
  };

  if (reviewed !== null && cash !== null && check.preview !== null && !blocked) {
    return (
      <OrderReview
        title={t("invest.review.subscribeTitle", "Confirm subscription")}
        description={t("invest.review.subscribeBody", "Your cash is put on hold, then units are minted.")}
        rows={[
          { label: t("invest.review.fund", "Fund"), value: fund },
          { label: t("invest.review.youPay", "You pay"), value: `${formatExactUsdt(cash, locale)} USDT` },
          { label: t("invest.review.youGet", "You get"), value: t("dash.unitsAmount", "{n, plural, one {{units} unit} other {{units} units}}", { n: pluralCount(check.preview), units: formatUnits(check.preview, locale) }) },
          { label: t("invest.navPerUnit", "NAV / unit"), value: `${formatUsdt(nav.nav, locale)} USDT` },
        ]}
        priceMoved={reviewed !== nav.nav}
        // Names the amount EXACTLY: a rounding formatter could read "0.00" over an amount that
        // still buys a fraction of a unit and submits.
        confirm={t("invest.investAmount", "Invest {amount} USDT", { amount: formatExactUsdt(cash, locale) })}
        submitting={submission.submitting}
        onBack={closeReview}
        onConfirm={() => void deal.submit(toWire(cash)).finally(closeReview)}
      />
    );
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (cash !== null && !blocked) setReviewed(nav.nav);
      }}
    >
      <SubscribeField
        amount={amount}
        check={check}
        nav={nav}
        disabled={blocked}
        onChange={deal.setAmount}
        short={short}
        action={
          <Button type="submit" autoFocus={returned} disabled={blocked || submission.submitting || cash === null}>
            {t("invest.review.subscribe", "Review subscription")}
          </Button>
        }
      />
    </form>
  );
}
