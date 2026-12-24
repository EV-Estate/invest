// The depth bars behind the book: each level's cumulative size, and that total as a
// fraction of the deepest level shown.

import type { BookLevel } from "@/shared/contracts/book";

import { asUnits, type Price, type Units } from "@/shared/lib/money";

export interface DepthRow {
  price: Price;
  size: Units;
  /** Cumulative units from the best level down to and including this one. */
  total: Units;
  /** `total / max(total across both sides)`, 0..1 — the width of the bar. */
  depth: number;
  orders: number;
}

/** The bar is a CSS percentage; this is the resolution it is computed at. */
const DEPTH_SCALE = 10_000n;

function accumulate(levels: readonly BookLevel[]): Omit<DepthRow, "depth">[] {
  let running = 0n;
  return levels.map(({ price, size, orders }) => {
    running += size;
    return { price, size, total: asUnits(running), orders };
  });
}

/**
 * Both sides at once, so the bars are drawn against ONE scale: a bid side three times
 * deeper than the ask side should look three times deeper, which per-side scaling hides.
 * Levels arrive best-first (`bids` highest, `asks` lowest) and come back in that order.
 */
export function depthRows(bids: readonly BookLevel[], asks: readonly BookLevel[]): { bids: DepthRow[]; asks: DepthRow[] } {
  const b = accumulate(bids);
  const a = accumulate(asks);
  const deepest = [...b, ...a].reduce((max, { total }) => (total > max ? total : max), 0n);
  const withDepth = (row: Omit<DepthRow, "depth">): DepthRow => ({ ...row, depth: deepest === 0n ? 0 : Number((row.total * DEPTH_SCALE) / deepest) / Number(DEPTH_SCALE) });
  return { bids: b.map(withDepth), asks: a.map(withDepth) };}
