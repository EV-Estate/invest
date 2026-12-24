"use client";

// The subscribe form. Extracted from the invest list when the product page arrived: a
// subscription has to behave identically wherever it is initiated from, and the surest
// way to guarantee that is one implementation.
//
// No `onDone`: `submitSubscribe` names what it moved (see `entities/fund/model/fund-resource`),
// so the page around this — and Home — refreshes itself. What became of the subscription is
// the page's to show (`./deal-outcome`).
//
// A subscription is a saga across banking's cash and invest's units: the answer is usually
// `reserved` — banking holds the cash, the units are minted when the relay captures it — so
// the receipt says pending, not minted. A refusal of banking's arrives as an error with its
// code; a retry of an earlier intent can also answer with a subscription that has failed since.

import { useLocale, useT } from "@evinvest/i18n/react";
import { Sparkles } from "lucide-react";

import { Button, Spinner } from "@evinvest/uikit";

import type { FundNav, Subscription } from "@/shared/contracts";
import { toWire } from "@/shared/lib/money";
import { formatExactUsdt } from "@/views/invest/lib/format";
import { checkSubscribe, submittable } from "@/views/invest/lib/subscribe-check";
import type { Deal } from "@/views/invest/lib/use-deal";
import { SubscribeField } from "@/views/invest/ui/subscribe-field";

export function SubscribePanel({ deal, nav }: { deal: Deal<Subscription>; nav: FundNav }) {
  const t = useT();
  const locale = useLocale();
  const { amount, submission } = deal;
  const check = checkSubscribe({ amount, nav });
  const cash = submittable(check);

  return (
    <div className="rounded-lg border border-border bg-secondary p-4">
      <SubscribeField
        amount={amount}
        check={check}
        nav={nav}
        onChange={deal.setAmount}
        action={
          <Button type="button" className="h-auto min-h-(--control-box) max-w-full shrink py-1 tabular-nums whitespace-normal wrap-anywhere" disabled={submission.submitting || cash === null} onClick={() => cash !== null && void deal.submit(toWire(cash))}>
            {submission.submitting ? <Spinner aria-hidden /> : <Sparkles className="size-4" />}
            {/* Names the amount once there is one to name, and names it EXACTLY: a rounding
                formatter could read "0.00" over an amount that still buys a fraction of a
                unit and submits. */}
            {check.cash !== null ? t("invest.investAmount", "Invest {amount} USDT", { amount: formatExactUsdt(check.cash, locale) }) : t("invest.subscribe", "Subscribe")}
          </Button>
        }
      />
    </div>
  );
}
