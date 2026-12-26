"use client";

// The subscribe form's one field: the amount, the action beside it, and the line under it
// — what the amount buys, or why it cannot go through.
//
// One uikit `Field` rather than a `<label>` around the lot: a label wrapping the tip, the
// Max and the input binds to the FIRST labelable element, which is the tip button, and the
// input is left with no accessible name. `htmlFor`/`id` pins the name to the input.

import { useLocale, useT } from "@evinvest/i18n/react";
import { type ReactNode, useId } from "react";

import { Field, FieldDescription, FieldError, FieldLabel, InputGroup, InputGroupAddon, InputGroupInput } from "@evinvest/uikit";

import type { FundNav } from "@/shared/contracts";
import { TipAnchor } from "@/shared/tips";
import { amountProblemText } from "@/shared/lib/amount-words";
import type { Units, Usdt } from "@/shared/lib/money";
import { formatExactUsdt, formatUnits, formatUsdt, pluralCount } from "@/views/invest/lib/format";
import type { SubscribeCheck } from "@/views/invest/lib/subscribe-check";

export function SubscribeField({
  amount,
  check,
  nav,
  short,
  action,
  disabled,
  onChange,
}: {
  amount: string;
  check: SubscribeCheck;
  nav: FundNav;
  /** What the account that pays lacks for this amount. Said and not enforced: the balance on the
   *  screen may be older than a transfer. */
  short: Usdt | null;
  /** The submit, under the field and its hint. */
  action: ReactNode;
  disabled: boolean;
  onChange: (amount: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const id = useId();
  const hintId = `${id}-hint`;
  const invalid = check.issue !== null;

  return (
    <Field className="gap-2" data-invalid={invalid || undefined}>
      <span className="flex items-center gap-1.5 text-sm">
        <FieldLabel htmlFor={id}>{t("invest.amountUsdt", "Amount (USDT)")}</FieldLabel>
        <TipAnchor anchor="invest.subscribe.amount" />
      </span>
      {/* No "Max": the balance, the limits of the permission and the fund's room each bound it. */}
      <InputGroup>
        <InputGroupInput id={id} value={amount} onChange={(e) => onChange(e.target.value)} inputMode="decimal" autoComplete="off" placeholder="0.00" disabled={disabled} aria-invalid={invalid || undefined} aria-describedby={hintId} className="tabular-nums" />
        <InputGroupAddon align="inline-end" aria-hidden>
          USDT
        </InputGroupAddon>
      </InputGroup>
      <SubscribeHint id={hintId} check={check} nav={nav} />
      <p role="status" className="text-xs text-accent-warn tabular-nums wrap-anywhere empty:hidden">
        {short !== null && t("invest.shortHint", "The account for this product is {amount} USDT short of this. Add money to it first.", { amount: formatExactUsdt(short, locale) })}
      </p>
      {action}
    </Field>
  );
}

/** One reason at a time, in the order `checkSubscribe` ranks them — the reader gets the
 *  sentence they can act on, not three at once. */
function SubscribeHint({ id, check, nav }: { id: string; check: SubscribeCheck; nav: FundNav }) {
  const t = useT();
  const locale = useLocale();
  const { preview, headroom, issue } = check;
  const unitArgs = (units: Units) => ({ n: pluralCount(units), units: formatUnits(units, locale) });
  const problem = (text: string) => (
    <FieldError id={id} className="text-xs">
      {text}
    </FieldError>
  );

  switch (issue) {
    case "dust":
      return problem(t("invest.dustHint", "Too small to buy a whole unit at {nav} — increase the amount.", { nav: formatUsdt(nav.nav, locale) }));
    // An amount past what the ledger can hold is past every cap too.
    case "above_limit":
    case "overCap":
      return problem(t("invest.overCapHint", "Only {n, plural, one {{units} unit is} other {{units} units are}} left before this fund reaches its cap — reduce the amount.", unitArgs(headroom)));
    case "negative":
    case "not_a_number":
    case "too_many_decimals":
    case "zero":
      return problem(amountProblemText(issue, t));
    case null:
      break;
  }
  return (
    <FieldDescription id={id} className="text-xs tabular-nums">
      {preview !== null ? t("invest.buysUnits", "Buys {n, plural, one {{units} unit} other {{units} units}} at {nav} USDT per unit.", { ...unitArgs(preview), nav: formatUsdt(nav.nav, locale) }) : t("invest.subscribeIdleHint", "Units are priced at the current NAV; the unit count is fixed at purchase and does not grow.")}
    </FieldDescription>
  );
}
