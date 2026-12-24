// The chart's data shapes and the one piece of arithmetic the live update needs: which
// bucket a trade falls into, and what it does to that bucket's bar. Pure and chart-agnostic
// — `ChartFeed` (./chart-feed) produces these, `use-candle-chart` hands them to the
// plotting engine, and neither the engine nor the wire shape leaks across.
//
// Prices are compared as exact base units, never as floats: a high/low decided on a rounded
// 18-decimal price is a wick that lies.

import type { Candle, CandleResolution, Trade } from "@/shared/contracts/book";

import { RESOLUTION_SECONDS } from "@/entities/book/lib/vocabulary";
import { asUnits, type Price, type Units } from "@/shared/lib/money";

/** One OHLCV bar as the chart consumes it. `time` is the bucket start in unix seconds. */
export interface Bar {
  time: number;
  open: Price;
  high: Price;
  low: Price;
  close: Price;
  volume: Units;
}

/** The start of the bucket a moment falls into. */
export function bucketStart(at: number, resolution: CandleResolution): number {
  const size = RESOLUTION_SECONDS[resolution];
  return Math.floor(at / size) * size;
}

/** A wire candle → a bar. */
export const barFromCandle = ({ time, open, high, low, close, volume }: Candle): Bar => ({ time: Number(time), open, high, low, close, volume });

const max = (a: Price, b: Price): Price => (a >= b ? a : b);
const min = (a: Price, b: Price): Price => (a <= b ? a : b);
/**
 * What a trade does to the bar it falls into.
 *
 * Same bucket as `last`: the close moves, the high/low widen, the volume grows. A later
 * bucket: a new bar opens at the trade's price. An EARLIER bucket — a trade delivered
 * after the bar it belongs to has closed — is ignored rather than rewriting history: the
 * next history fetch carries the hub's own aggregate, which is the authority.
 */
export function applyTrade(last: Bar | null, trade: Trade, resolution: CandleResolution): Bar | null {
  const at = bucketStart(Number(trade.executed_at), resolution);
  if (last === null || at > last.time) {
    return { time: at, open: trade.price, high: trade.price, low: trade.price, close: trade.price, volume: trade.size };
  }
  if (at < last.time) return null;
  return {
    ...last,
    high: max(last.high, trade.price),
    low: min(last.low, trade.price),
    close: trade.price,
    volume: asUnits(last.volume + trade.size),
  };
}

/** How far back one screenful of history reaches — enough bars to fill a chart. */
export const HISTORY_BARS = 300;

export function historyFrom(now: number, resolution: CandleResolution): number {
  return bucketStart(now, resolution) - RESOLUTION_SECONDS[resolution] * HISTORY_BARS;
}
