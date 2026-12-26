"use client";

// The order form: side, kind, time in force, price, size — and, before the submit, what
// the order costs and what is there to pay it with. The arithmetic and the wire body live
// in `../lib/order-form`; this file owns the state, the submit and the outcome.
//
// A closed book and a caller locked below `invest` are stated before the action rather
// than after a failed submit; a 412 that still comes back (the gate moved under us) is
// shown the same way, as "contact support" with the address, rather than as an error code.

import { useRef, useState } from "react";

import { useT } from "@evinvest/i18n/react";
import { Tabs, TabsTrigger } from "@evinvest/uikit";

import { bookSnapshotResource, placeOrder } from "@/entities/book/model/book-resource";
import type { PositionList } from "@/shared/contracts";
import type { BookPolicy, BookSnapshot, Order, OrderSide } from "@/shared/contracts/book";
import { asUnits, type Price, toWire } from "@/shared/lib/money";
import { type Read, useResource } from "@/shared/lib/resource";
import { ResourceError } from "@/shared/ui/resource-error";
import { TipAnchor } from "@/shared/tips";
import { CabinetTabsList } from "@/shared/ui/tabs-list";
import { EMPTY_ORDER_DRAFT, orderSubmissionFor, placeOrderBody, type OrderContext, type OrderDraft, type OrderSubmission } from "@/views/trade/lib/order-form";
import { OrderFormFields } from "@/views/trade/ui/order-form-fields";
import { OrderGate, OrderOutcome, type Outcome } from "@/views/trade/ui/order-form-notes";
import { TerminalPane, TerminalPaneBody, TerminalPaneHeader } from "@/views/trade/ui/terminal";

/** A price handed over by a click on a book level. `at` makes two clicks on the same
 *  level two picks — the trader may have edited the price in between. */
export interface PricePick {
  price: Price;
  at: number;
}

/** What a market order would trade around: the best level on the other side, else the
 *  last print. `null` on an empty book, which is exactly when a market order is refused. */
function referencePrice(book: BookSnapshot | null, side: OrderSide): Price | null {
  const opposite = side === "buy" ? book?.asks[0]?.price : book?.bids[0]?.price;
  return opposite ?? book?.last_price ?? null;
}

export function OrderFormPane({
  service,
  policyRead,
  positions,
  locked,
  pick,
}: {
  service: string;
  policyRead: Read<BookPolicy>;
  positions: Read<PositionList>;
  locked: boolean;
  pick: PricePick | null;
}) {
  const t = useT();
  const book = useResource(bookSnapshotResource, service);
  const [draft, setDraft] = useState<OrderDraft>(EMPTY_ORDER_DRAFT);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Read and written only inside the submit handler: the id must survive a failed
  // attempt without triggering a render, which is what a ref is for.
  const submission = useRef<OrderSubmission | null>(null);

  // A pick is an event, applied during render the way `Settled` (shared/ui/motion) adjusts state
  // — never in an effect, which would paint one frame with the old price.
  const [seenPick, setSeenPick] = useState(pick);
  if (pick !== seenPick) {
    setSeenPick(pick);
    if (pick) setDraft((d) => ({ ...d, kind: "limit", price: toWire(pick.price) }));
  }

  const policy = policyRead.data ?? null;
  const list = positions.data?.positions;
  const context: OrderContext = {
    policy,
    // The account that pays is shown on the product page, not here: a buy is checked against
    // it by banking's hold when the order is placed.
    availableCash: null,
    availableUnits: list ? (list.find((p) => p.service === service)?.units_free ?? asUnits(0n)) : null,
    referencePrice: referencePrice(book.data ?? null, draft.side),
  };
  // Only a policy that was read can say "closed"; without one the form is off and says why.
  const closed = policy?.book_open === false;
  const disabled = busy || closed || locked || policy === null;

  const submit = async () => {
    const key = orderSubmissionFor(submission.current, service, draft);
    submission.current = key;
    const body = placeOrderBody(service, draft, context, key.id);
    if (!body) return;
    setBusy(true);
    setOutcome(null);
    try {
      const order: Order = await placeOrder(body);
      setOutcome({ order });
      // The price stays — the next order is usually near the last — the size does not.
      setDraft((d) => ({ ...d, size: "" }));
      submission.current = null;
    } catch (error) {
      setOutcome({ error });
    } finally {
      setBusy(false);
    }
  };

  return (
    <TerminalPane area="form">
      <TerminalPaneHeader>
        <Tabs value={draft.side} onValueChange={(v) => setDraft((d) => ({ ...d, side: v === "sell" ? "sell" : "buy" }))} className="w-full">
          <CabinetTabsList className="h-7 w-full">
            <TabsTrigger value="buy" className="text-xs data-[state=active]:text-positive">
              {t("trade.form.buy", "Buy")}
            </TabsTrigger>
            <TabsTrigger value="sell" className="text-xs data-[state=active]:text-accent-error">
              {t("trade.form.sell", "Sell")}
            </TabsTrigger>
          </CabinetTabsList>
        </Tabs>
      </TerminalPaneHeader>
      <TerminalPaneBody>
        {policy === null && policyRead.error !== null && <ResourceError error={policyRead.error} onRetry={() => void policyRead.refresh()} retrying={policyRead.isValidating} className="mx-3 mt-3" />}
        <OrderGate closed={closed} locked={locked} unbacked={policy?.allow_unbacked_trading === true} />
        <OrderFormFields draft={draft} context={context} positions={positions} disabled={disabled} busy={busy} onChange={setDraft} onSubmit={submit} />
        {outcome && <OrderOutcome service={service} outcome={outcome} />}
        {/* Collapsed (see the catalog) and last in flow: the book vs. NAV subscription is the
            one thing a newcomer to this screen has not been told, and the form is where they
            find out they need it — but opening it must move none of the controls above.
            TODO(lib): summary focus ring — the kit's `<summary>` has no focus-visible style of
            its own, so the cabinet's tinted global ring would paint it; overridden here. */}
        <TipAnchor anchor="trade.book" className="mx-3 mb-3 [&>summary]:rounded-sm [&>summary]:outline-none [&>summary]:focus-visible:ring-2 [&>summary]:focus-visible:ring-ring" />
      </TerminalPaneBody>
    </TerminalPane>
  );
}
