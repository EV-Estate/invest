"use client";

// The redeem form and the queue that follows a redemption. Extracted from the invest list
// when the product page arrived: a deal has to behave identically wherever it is initiated
// from, and the surest way to guarantee that is one implementation. The subscribe form is
// `./subscribe-panel` — it grew a balance, a tier gate and a top-up of its own (#396).
//
// Neither takes an `onDone`. The mutations they call name what they moved (see
// `entities/fund/model/fund-resource.ts`), so the page around them — and Home, and Wallet,
// and anything else showing a figure a deal touched — refreshes itself. A callback per
// panel was the same job done once per call site, which is the version that goes stale.

import { useLocale, useT } from "@evinvest/i18n/react";
import { ArrowDownToLine, Clock, X } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle, Button, Input, Spinner } from "@evinvest/uikit";

import { cancelRedemption, submitRedeem } from "@/entities/fund/model/fund-resource";
import type { FundNav, Position, Redemption } from "@/shared/contracts";
import { errorMessage, refusalText } from "@/shared/lib/api-client";
import { amountProblemText } from "@/shared/lib/amount-words";
import { cn } from "@/shared/lib/cn";
import type { Intent } from "@/shared/lib/idempotency";
import { asUnits, cashFor, fromWire, parseUnits, toWire } from "@/shared/lib/money";
import { useSubmission } from "@/shared/lib/use-submission";
import { TipAnchor } from "@/shared/tips";
import { Panel, PanelPresence } from "@/shared/ui/motion-panel";
import { SectionLabel } from "@/shared/ui/page-frame";
import { formatUnits, formatUsdt, pluralCount } from "@/views/invest/lib/format";
import { hasNotice, SubmissionNotice } from "@/views/invest/ui/submission-notice";
import { TradeLink } from "@/views/invest/ui/trade-link";

const send = ({ service, amount, key }: Intent) => submitRedeem({ service, units: amount, idempotency_key: key });

/** `inKind`: the units are not backed by fund cash, so the hub refuses the redeem (412) —
 *  the form says so before the click, and offers the book instead. */
export function RedeemPanel({ service, position, nav, inKind = false }: { service: string; position: Position; nav: FundNav; inKind?: boolean }) {
  const t = useT();
  const locale = useLocale();
  const [units, setUnits] = useState("");
  const [done, setDone] = useState<Redemption | null>(null);
  const submission = useSubmission("redeem", service, send);
  const asked = submission.pending && fromWire(submission.pending.amount);

  // The hub refuses more than the free units: the rest is held by orders and redemptions.
  const free = position.units_free;
  const typed = parseUnits(units, { limit: free });

  const settle = async (attempt: () => Promise<Redemption | null>) => {
    setDone(null);
    const redemption = await attempt();
    if (redemption === null) return;
    setDone(redemption);
    setUnits("");
  };

  return (
    <div className="space-y-3 rounded-lg border border-border bg-secondary p-4">
      <PanelPresence>
        {done && (
          <Panel key="receipt" from="bottom">
            <Alert>
              <Clock className="size-4 text-accent-warn" />
              <RedemptionReceipt redemption={done} />
            </Alert>
          </Panel>
        )}
        {hasNotice(submission) && (
          <Panel key="error" from="bottom">
            <SubmissionNotice
              title={t("invest.redeemFailed", "Redemption failed")}
              asked={asked === null ? null : t("invest.askedToRedeem", "You asked to redeem {n, plural, one {{units} unit} other {{units} units}}.", { n: pluralCount(asUnits(asked)), units: formatUnits(asUnits(asked), locale) })}
              submission={submission}
              onRetry={() => {
                // Should the retry be refused, the reader confirms these units again.
                if (submission.pending) setUnits(submission.pending.amount);
                void settle(submission.retry);
              }}
            />
          </Panel>
        )}
      </PanelPresence>

      {/* The one genuinely surprising rule of this product, stated on the action itself —
          unless the action is refused outright, when the refusal is the rule. */}
      {!inKind && (
        <p className="flex items-start gap-1.5 text-xs text-accent-warn">
          <Clock className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {t("invest.redeemTimingNote", "Your units are reserved the moment you submit, but the cash is priced when the redemption settles — not now. A figure shown here is an estimate at today's NAV.")}
            <TipAnchor anchor="invest.redeem.queue" />
          </span>
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-48 flex-1 flex-col gap-1.5">
          <span className="flex items-center justify-between text-sm">
            <span className="flex items-center gap-1.5">
              {t("invest.unitsToRedeem", "Units to redeem")}
              <TipAnchor anchor="invest.redeem.units" />
            </span>
            <button type="button" disabled={free === 0n} className="text-xs text-primary-ink hover:underline" onClick={() => setUnits(toWire(free))}>
              {t("ui.max", "Max")}
            </button>
          </span>
          <Input value={units} onChange={(e) => setUnits(e.target.value)} inputMode="decimal" placeholder="0.00" className="w-full" />
        </label>
        <Button type="button" variant="outline" disabled={inKind || submission.submitting || !typed.ok} onClick={() => typed.ok && void settle(() => submission.submit(toWire(typed.value)))}>
          {submission.submitting ? <Spinner aria-hidden /> : <ArrowDownToLine className="size-4" />}
          {t("invest.redeem", "Redeem")}
        </Button>
      </div>

      {inKind && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent-warn/30 bg-accent-warn/5 px-3 py-2">
          <p className="text-xs text-accent-warn">{t("invest.redeemUnbacked", "Units of this product are not backed by fund cash — sell them on the book instead of redeeming.")}</p>
          {/* Renders only while the book is open — a closed book has no way out to offer. */}
          <TradeLink service={service} />
        </div>
      )}

      <p className={cn("text-xs", !typed.ok && typed.reason !== "empty" ? "text-accent-error" : "text-ink-soft")}>
        {typed.ok
          ? t("invest.redeemEstimate", "≈ {amount} USDT at today's NAV — the settle price may differ.", { amount: formatUsdt(cashFor(typed.value, nav.nav), locale) })
          : typed.reason === "empty" || typed.reason === "above_limit"
            ? t("invest.unitsFree", "{n, plural, one {{units} unit is} other {{units} units are}} free to redeem.", { n: pluralCount(free), units: formatUnits(free, locale) })
            : amountProblemText(typed.reason, t)}
      </p>
    </div>
  );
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

/** Queued redemptions for this product, inline — they belong to the fund they came from,
 *  not to a separate activity list the holder has to go and find. */
export function QueuedList({ items }: { items: Redemption[] }) {
  const t = useT();
  const locale = useLocale();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const cancel = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await cancelRedemption(id);
    } catch (e) {
      // The error itself: `errorMessage` resolves its `code` in the reader's locale.
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-accent-warn/30 bg-accent-warn/5 p-3">
      <SectionLabel className="flex items-center gap-1.5 text-accent-warn">
        {t("invest.awaitingSettlement", "Awaiting settlement")}
        <TipAnchor anchor="invest.activity.status" />
      </SectionLabel>
      {!!error && <p className="text-xs text-accent-error">{errorMessage(error, t)}</p>}
      {items.map((r) => (
        <div key={r.id} className="flex items-center justify-between gap-3 text-sm">
          <span>
            <span className="font-medium">{t("dash.unitsAmount", "{n, plural, one {{units} unit} other {{units} units}}", { n: pluralCount(r.units), units: formatUnits(r.units, locale) })}</span>{" "}
            <span className="text-ink-soft">{t("invest.reservedPricedAtSettle", "reserved, priced at settle")}</span>
          </span>
          <span className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy === r.id} onClick={() => cancel(r.id)}>
              {busy === r.id ? <Spinner className="size-3" aria-hidden /> : <X className="size-3" />}
              {t("ui.cancel", "Cancel")}
            </Button>
            <TipAnchor anchor="invest.activity.cancel" />
          </span>
        </div>
      ))}
    </div>
  );
}
