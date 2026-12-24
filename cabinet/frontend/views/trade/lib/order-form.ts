// The order form's model: what the trader has typed, whether it can be sent, what it
// costs, and the exact wire body it becomes. Pure and React-free, so the rules the hub
// enforces with a 400 — tick, lot, funds — are stated here before the submit and tested
// here rather than discovered against the BFF.
//
// The previews are display-only and the hub re-derives all of them, but a preview that
// disagrees with the ledger by a rounding error is still a preview that lied.

import type { BookPolicy, OrderKind, OrderSide, OrderTif, PlaceOrderBody } from "@/shared/contracts/book";

import { asUsdt, cashFor, parsePrice, parseUnits, type Price, toWire, type Units, type Usdt } from "@/shared/lib/money";

export interface OrderDraft {
  side: OrderSide;
  kind: OrderKind;
  tif: OrderTif;
  /** Ignored for a market order — the hub derives the limit from the quote. */
  price: string;
  size: string;
}

export const EMPTY_ORDER_DRAFT: OrderDraft = { side: "buy", kind: "limit", tif: "gtc", price: "", size: "" };

/** What the form knows about the world the draft is sent into. */
export interface OrderContext {
  policy: Pick<BookPolicy, "taker_fee_bps" | "price_tick" | "lot_size"> | null;
  /** Cash available to a buy — or `null` when unknown, which checks nothing. */
  availableCash: Usdt | null;
  /** Free units available to a sell — or `null` when unknown, which checks nothing either. */
  availableUnits: Units | null;
  /** What a market order would trade around: the best opposite level, else the last
   *  print. `null` when the book is empty, which is exactly when a market order is refused. */
  referencePrice: Price | null;
}

/** Why the draft cannot be sent, in the order the form should point at. `null` = send it. */
export type OrderDraftProblem = "price" | "tick" | "size" | "lot" | "funds" | "noQuote";

/** Whether `value` is a whole multiple of `step`. A step of zero or none means "any". */
const onGrid = (value: bigint, step: bigint | undefined): boolean => step === undefined || step === 0n || value % step === 0n;

const typedPrice = (draft: OrderDraft): Price | null => {
  const typed = parsePrice(draft.price);
  return typed.ok ? typed.value : null;
};

const typedSize = (draft: OrderDraft): Units | null => {
  const typed = parseUnits(draft.size);
  return typed.ok ? typed.value : null;
};

/** The price the order is valued at for the preview: the limit, or the reference for a market order. */
export function effectivePrice(draft: OrderDraft, context: OrderContext): Price | null {
  return draft.kind === "market" ? context.referencePrice : typedPrice(draft);
}

/** `price × size`, or `null` while either is missing. */
export function orderNotional(draft: OrderDraft, context: OrderContext): Usdt | null {
  const price = effectivePrice(draft, context);
  const size = typedSize(draft);
  return price === null || size === null ? null : cashFor(size, price);
}

/**
 * The taker fee on the notional, `notional × bps / 10000`. A post-only order can only ever
 * make, so its fee is zero by construction; a resting limit that later gets lifted pays
 * nothing either, but the form cannot know whether a limit will cross, so it shows the
 * taker figure as the ceiling. `null` without the policy: the rate is unknown, not zero.
 */
export function takerFee(notional: Usdt, draft: OrderDraft, policy: OrderContext["policy"]): Usdt | null {
  if (draft.tif === "alo" && draft.kind === "limit") return asUsdt(0n);
  return policy && asUsdt((notional * BigInt(policy.taker_fee_bps)) / 10_000n);
}

export function orderDraftProblem(draft: OrderDraft, context: OrderContext): OrderDraftProblem | null {
  if (draft.kind === "limit") {
    const price = typedPrice(draft);
    if (price === null) return "price";
    if (!onGrid(price, context.policy?.price_tick)) return "tick";
  } else if (context.referencePrice === null) {
    return "noQuote";
  }
  const size = typedSize(draft);
  if (size === null) return "size";
  if (!onGrid(size, context.policy?.lot_size)) return "lot";
  if (draft.side === "sell") {
    if (context.availableUnits !== null && size > context.availableUnits) return "funds";
  } else {
    const notional = orderNotional(draft, context);
    // A buy escrows the notional plus the fee it may pay as taker.
    if (notional !== null && context.availableCash !== null && notional + (takerFee(notional, draft, context.policy) ?? 0n) > context.availableCash) return "funds";
  }
  return null;
}

/** The wire body for a sendable draft, or `null` — the button is disabled on the same rule. */
export function placeOrderBody(service: string, draft: OrderDraft, context: OrderContext, clientOrderId: string): PlaceOrderBody | null {
  const size = typedSize(draft);
  const price = typedPrice(draft);
  if (size === null || orderDraftProblem(draft, context) !== null) return null;
  const base = { service, side: draft.side, kind: draft.kind, size: toWire(size), client_order_id: clientOrderId };
  // A market order carries neither price nor tif: the hub derives the limit from the quote
  // and a market order is immediate by nature. Sending `tif: "gtc"` with it would be
  // asking to rest something that cannot rest.
  if (draft.kind === "market") return base;
  return price === null ? null : { ...base, tif: draft.tif, price: toWire(price) };
}

/**
 * The retry contract: one `client_order_id` per distinct intent, the SAME id on a retry
 * of it. A draft edited after a failure is a new decision and gets a new id; a resend of
 * the identical body after a timeout must reuse the old one, or the double click the id
 * exists to absorb lands two orders (the hub answers 409 to a reuse, which is the safe
 * side). Same shape as `SubmissionKey` in `shared/lib/idempotency`.
 */
export interface OrderSubmission {
  id: string;
  fingerprint: string;
}

export function orderFingerprint(service: string, draft: OrderDraft): string {
  // The amounts as they go over the wire: "10" and "10.0" are one order.
  const wire = (amount: Price | Units | null): string => (amount === null ? "" : toWire(amount));
  const terms = draft.kind === "market" ? ["", ""] : [draft.tif, wire(typedPrice(draft))];
  return JSON.stringify([service, draft.side, draft.kind, ...terms, wire(typedSize(draft))]);
}

export function orderSubmissionFor(previous: OrderSubmission | null, service: string, draft: OrderDraft, mint: () => string = () => crypto.randomUUID()): OrderSubmission {
  const fingerprint = orderFingerprint(service, draft);
  if (previous && previous.fingerprint === fingerprint) return previous;
  return { id: mint(), fingerprint };
}

