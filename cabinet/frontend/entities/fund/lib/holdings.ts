import type { Position, PositionList } from "@/shared/contracts";
import { asUnits, asUsdt, ratioPct, type Units, type Usdt } from "@/shared/lib/money";

/** Everything the caller owns in a fund. `units` alone leaves out what rests in sell orders. */
export const ownedUnits = (position: Position): Units => asUnits(position.units_free + position.units_in_orders);

/**
 * Whether the account holds any units at all — `null` when the positions have not been
 * read, which is a different answer from "none".
 */
export function hasHoldings(list: PositionList | undefined): boolean | null {
  if (list === undefined) return null;
  return list.positions.some((position) => ownedUnits(position) > 0n);
}
export interface HoldingsSummary {
  /** What everything the caller owns is worth. */
  value: Usdt;
  /** Unrealised P&L across every position. */
  pnl: Usdt;
  /** What the caller put in, at cost basis. */
  netContributed: Usdt;
  /** The all-time return as a percentage, or `null` off a zero cost basis — undefined, not 0%. */
  allTimePct: number | null;
}

export function summariseHoldings(positions: readonly Position[]): HoldingsSummary {
  const total = (figure: (position: Position) => Usdt): Usdt => asUsdt(positions.reduce((sum, position) => sum + figure(position), 0n));
  const pnl = total((p) => p.pnl);
  const netContributed = total((p) => p.cost_basis);
  return { value: total((p) => p.value), pnl, netContributed, allTimePct: ratioPct(pnl, netContributed) };
}
