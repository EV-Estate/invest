"use client";

// The redeem form and its review step.
//
// Takes no `onDone`: the mutation names what it moved (see
// `entities/fund/model/fund-resource.ts`), so the page around it refreshes itself.

import { useLocale, useT } from "@evinvest/i18n/react";
import { Clock } from "lucide-react";
import { useId, useState } from "react";

import { Alert, AlertDescription, Button, Field, FieldDescription, FieldError, FieldLabel, InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@evinvest/uikit";

import type { FundNav, Position, Redemption } from "@/shared/contracts";
import { amountProblemText } from "@/shared/lib/amount-words";
import { cashFor, type Nav, parseUnits, toWire } from "@/shared/lib/money";
import { TipAnchor } from "@/shared/tips";
import { formatExactUnits, formatExactUsdt, formatUnits, formatUsdt, pluralCount } from "@/views/invest/lib/format";
import type { Deal } from "@/views/invest/lib/use-deal";
import { OrderReview } from "@/views/invest/ui/order-review";
import { TradeLink } from "@/views/invest/ui/trade-link";

/** `inKind`: the units are not backed by fund cash, so the hub refuses the redeem (412) —
 *  the form says so before the click, and offers the book instead. */
export function RedeemPanel({ deal, fund, position, nav, inKind, blocked }: { deal: Deal<Redemption>; fund: string; position: Position; nav: FundNav; inKind: boolean; blocked: boolean }) {
  const t = useT();
  const locale = useLocale();
  const id = useId();
  const { amount: units, setAmount: setUnits, submission } = deal;
  /** The price the reader reviewed at; `null` while the form is up. */
  const [reviewed, setReviewed] = useState<Nav | null>(null);
  /** The form came back from its review step: the button that opened it takes the focus. */
  const [returned, setReturned] = useState(false);
  const closeReview = () => {
    setReviewed(null);
    setReturned(true);
  };

  // The hub refuses more than the free units: the rest is held by orders and redemptions.
  const free = position.units_free;
  const typed = parseUnits(units, { limit: free });
  const closed = blocked || inKind;
  const problem = !typed.ok && typed.reason !== "empty" && typed.reason !== "above_limit" ? amountProblemText(typed.reason, t) : null;

  if (reviewed !== null && typed.ok && !closed) {
    return (
      <OrderReview
        title={t("invest.review.redeemTitle", "Confirm redemption")}
        description={t("invest.review.redeemBody", "Units are reserved now. The cash is priced when it settles.")}
        rows={[
          { label: t("invest.review.fund", "Fund"), value: fund },
          { label: t("invest.review.youRedeem", "You redeem"), value: t("dash.unitsAmount", "{n, plural, one {{units} unit} other {{units} units}}", { n: pluralCount(typed.value), units: formatExactUnits(typed.value, locale) }) },
          { label: t("invest.review.payout", "Estimated payout"), value: `${formatExactUsdt(cashFor(typed.value, nav.nav), locale)} USDT` },
          { label: t("invest.navPerUnit", "NAV / unit"), value: `${formatUsdt(nav.nav, locale)} USDT` },
        ]}
        priceMoved={reviewed !== nav.nav}
        confirm={t("invest.redeem", "Redeem")}
        submitting={submission.submitting}
        onBack={closeReview}
        onConfirm={() => void deal.submit(toWire(typed.value)).finally(closeReview)}
      />
    );
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed.ok && !closed) setReviewed(nav.nav);
      }}
    >
      {inKind ? (
        <Alert tone="warn">
          <AlertDescription className="flex flex-col items-start gap-2">
            {t("invest.redeemUnbacked", "Units of this product are not backed by fund cash — sell them on the book instead of redeeming.")}
            {/* Renders only while the book is open — a closed book has no way out to offer. */}
            <TradeLink service={position.service} />
          </AlertDescription>
        </Alert>
      ) : (
        // The one genuinely surprising rule of this product, stated on the action itself.
        <div className="flex items-start gap-1.5 text-xs text-accent-warn">
          <Clock className="mt-0.5 size-3.5 shrink-0" />
          <div>
            <p>{t("invest.redeemTimingNote", "Your units are reserved the moment you submit, but the cash is priced when the redemption settles — not now. A figure shown here is an estimate at today's NAV.")}</p>
            <TipAnchor anchor="invest.redeem.queue" />
          </div>
        </div>
      )}
      <Field className="gap-2" data-invalid={problem !== null || undefined}>
        <span className="flex items-center gap-1.5 text-sm">
          <FieldLabel htmlFor={id}>{t("invest.unitsToRedeem", "Units to redeem")}</FieldLabel>
          <TipAnchor anchor="invest.redeem.units" />
        </span>
        <InputGroup>
          <InputGroupInput id={id} value={units} onChange={(e) => setUnits(e.target.value)} inputMode="decimal" autoComplete="off" placeholder="0.00" disabled={blocked} aria-invalid={problem !== null || undefined} aria-describedby={`${id}-hint`} className="tabular-nums" />
          <InputGroupAddon align="inline-end">
            <InputGroupButton type="button" disabled={blocked || free === 0n} onClick={() => setUnits(toWire(free))}>
              {t("ui.max", "Max")}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        {problem !== null ? (
          <FieldError id={`${id}-hint`} className="text-xs">
            {problem}
          </FieldError>
        ) : (
          <FieldDescription id={`${id}-hint`} className="text-xs tabular-nums wrap-anywhere">
            {typed.ok
              ? t("invest.redeemEstimate", "≈ {amount} USDT at today's NAV — the settle price may differ.", { amount: formatUsdt(cashFor(typed.value, nav.nav), locale) })
              : t("invest.unitsFree", "{n, plural, one {{units} unit is} other {{units} units are}} free to redeem.", { n: pluralCount(free), units: formatUnits(free, locale) })}
          </FieldDescription>
        )}
      </Field>
      <Button type="submit" autoFocus={returned} disabled={closed || submission.submitting || !typed.ok}>
        {t("invest.review.redeem", "Review redemption")}
      </Button>
    </form>
  );
}
