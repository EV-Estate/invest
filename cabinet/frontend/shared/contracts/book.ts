// The secondary market in an allocation's units — invest-core's central limit order book,
// bridged by the BFF under `/api/book/*`. The schemas mirror the BFF's DTOs
// (`cabinet/backend/src/dto.rs`, the `book` section); the socket frame is the BFF's own
// envelope around them.

import * as z from "zod/mini";

import { nav, nextCursor, openWord, percentOrBlank, price, priceOrBlank, revision, stamp, units, usdt, usdtOrBlank } from "./wire";

/** `buy` takes units for cash, `sell` the reverse. The wire's own words. */
export type OrderSide = "buy" | "sell";

/** A `limit` rests at its price; a `market` crosses whatever is there, capped by the
 *  policy's slippage. */
export type OrderKind = "limit" | "market";

/** `gtc` rests until filled or cancelled, `ioc` fills what it can and cancels the rest,
 *  `alo` (post-only) is refused rather than crossing the spread. */
export type OrderTif = "gtc" | "ioc" | "alo";

/** Why a `cancelled` order is cancelled — `""` on every other state. `user` is the owner's
 *  own cancel; the other two are the hub cancelling what an IOC limit / a market order
 *  could not fill at once, which is how a cancelled order can still carry `filled > 0`. */
export type OrderCancelReason = "user" | "ioc_remainder" | "market_remainder";

/** The candle buckets the hub aggregates; the wire's own vocabulary. */
export type CandleResolution = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";

export const orderSchema = z.object({
  id: z.string(),
  service: z.string(),
  /** Set only on the caller's own orders. */
  user_id: z.string(),
  side: openWord<OrderSide>(),
  kind: openWord<OrderKind>(),
  tif: openWord<OrderTif>(),
  /** The limit — for a market order, the one invest-core derived from the quote at placement. */
  price,
  size: units,
  filled: units,
  remaining: units,
  /** `null` until the first fill. */
  avg_fill_price: priceOrBlank,
  fee_paid: usdt,
  /** `open` | `partially_filled` | `filled` | `cancelled` | `rejected`. */
  state: z.string(),
  /** Set only on `rejected`. */
  reject_reason: z.string(),
  /** Set only on `cancelled`. */
  cancel_reason: openWord<OrderCancelReason>(),
  client_order_id: z.string(),
  created_at: stamp,
  updated_at: stamp,
});
export type Order = z.infer<typeof orderSchema>;

export const orderListSchema = z.object({ orders: z.array(orderSchema) });
export type OrderList = z.infer<typeof orderListSchema>;

export const orderHistorySchema = z.object({ orders: z.array(orderSchema), next_cursor: nextCursor });
export type OrderHistory = z.infer<typeof orderHistorySchema>;

/**
 * One fill. On the public tape `user_side` and `order_id` are `""` and `fee` is `null`; on
 * the caller's own tape they are the caller's side, their order and what they paid as taker
 * (`null` when they were the maker). A counterparty is never disclosed on either.
 */
export const tradeSchema = z.object({
  id: z.string(),
  service: z.string(),
  price,
  size: units,
  /** The side that crossed the spread. */
  taker_side: openWord<OrderSide>(),
  executed_at: stamp,
  user_side: openWord<OrderSide>(),
  order_id: z.string(),
  fee: usdtOrBlank,
});
export type Trade = z.infer<typeof tradeSchema>;

export const tradeListSchema = z.object({ trades: z.array(tradeSchema) });
export type TradeList = z.infer<typeof tradeListSchema>;

export const fillListSchema = z.object({ trades: z.array(tradeSchema), next_cursor: nextCursor });
export type FillList = z.infer<typeof fillListSchema>;

/** One aggregated price level of one side. */
export const bookLevelSchema = z.object({ price, size: units, orders: z.number() });
export type BookLevel = z.infer<typeof bookLevelSchema>;

/**
 * The book as of `revision`: `bids` best (highest) first, `asks` best (lowest) first.
 * `last_price` is `null` before the first trade; `mid`/`spread` unless both sides have a
 * level; `change_24h` when there is no trade a day back. `nav` is the fund's accounting
 * mark, carried so a ticker can show both prices side by side.
 */
export const bookSnapshotSchema = z.object({
  service: z.string(),
  revision,
  bids: z.array(bookLevelSchema),
  asks: z.array(bookLevelSchema),
  last_price: priceOrBlank,
  last_side: openWord<OrderSide>(),
  mid: priceOrBlank,
  spread: priceOrBlank,
  nav,
  volume_24h: units,
  change_24h: percentOrBlank,
  as_of: stamp,
});
export type BookSnapshot = z.infer<typeof bookSnapshotSchema>;

/** One OHLCV bucket; `time` is its start. Empty buckets are omitted — a chart carries the
 *  last close forward itself. */
export const candleSchema = z.object({ time: stamp, open: price, high: price, low: price, close: price, volume: units });
export type Candle = z.infer<typeof candleSchema>;

export const candleListSchema = z.object({
  candles: z.array(candleSchema),
  service: z.string(),
  resolution: openWord<CandleResolution>(),
});
export type CandleList = z.infer<typeof candleListSchema>;

/** One allocation's trading terms. `updated_at` is `"0"` when the product has no policy row
 *  — the defaults, and a closed book. */
export const bookPolicySchema = z.object({
  service: z.string(),
  book_open: z.boolean(),
  /** The fee in force, not the one on its way. */
  taker_fee_bps: z.number(),
  price_tick: price,
  lot_size: units,
  market_slippage_bps: z.number(),
  /** The operator acknowledged that the units trade unbacked by fund cash; the terminal
   *  tells buyers the book is their only exit. */
  allow_unbacked_trading: z.boolean(),
  updated_at: stamp,
  pending_taker_fee_rise: z.optional(z.object({ id: z.string(), taker_fee_bps: z.number(), effective_from: stamp, requested_at: stamp })),
});
export type BookPolicy = z.infer<typeof bookPolicySchema>;

/** The place-order body, exactly as `POST /api/book/orders` reads it. `price` is absent
 *  for a market order (the hub derives the limit from the quote); `tif` is absent for one
 *  too, since a market order is by nature immediate-or-cancel. */
export interface PlaceOrderBody {
  service: string;
  side: OrderSide;
  kind: OrderKind;
  tif?: OrderTif;
  price?: string;
  size: string;
  /** 1..64 chars, unique per service — the retry key. A resend of the same intent carries
   *  the same id and lands one order (a reuse answers 409). */
  client_order_id: string;
}

/** The admin body for `POST /api/admin/allocations/book`. The three optional fields are
 *  sent only when the operator set them: absent means "keep the hub's value". */
export interface SetBookPolicyBody {
  service: string;
  book_open: boolean;
  taker_fee_bps: number;
  price_tick?: string;
  lot_size?: string;
  market_slippage_bps?: number;
  /** The operator's acknowledgement that units held `in_kind` may trade for cash the fund
   *  does not hold. Always sent: the hub refuses to open such a book — and refuses orders
   *  on it — while this is `false`, and a left-out field reads as `false` on the BFF. */
  allow_unbacked_trading: boolean;
}

// ── The realtime frame ─────────────────────────────────────────────────────────

/**
 * Everything `/api/book/ws` is allowed to say.
 *
 * This is a delivery: the frame carries the same snapshot `GET /api/book` answers and the
 * latest public trades, so the book on screen is rendered from it directly. Nothing personal
 * rides on it — no balance and no other user's orders. The caller's own orders are still a
 * REST read: `orders_revision` only says WHEN to re-issue it.
 */
const bookFrameSchema = z.object({
  type: z.literal("book"),
  /** `null` only if invest-core sent a frame without one, which its contract does not allow. */
  snapshot: z.nullable(bookSnapshotSchema),
  /** Newest first. */
  trades: z.array(tradeSchema),
  /** The book revision at which the caller's own orders last changed; "0" = never. */
  orders_revision: revision,
});
export type BookFrame = z.infer<typeof bookFrameSchema>;

const heartbeatFrameSchema = z.object({ type: z.literal("heartbeat") });

export const bookSocketFrameSchema = z.discriminatedUnion("type", [bookFrameSchema, heartbeatFrameSchema]);
export type BookSocketFrame = z.infer<typeof bookSocketFrameSchema>;
