// "Pin cap to issued": close a product's supply at exactly what is out. Pure, so the three
// rules that make the button safe to offer — nothing to pin while an emission is still in
// the relay, nothing to pin while nothing has settled, nothing to do when the cap already
// sits there — are tested here rather than discovered against a live product.

import type { Units } from "@/shared/lib/money";
export type PinCapVerdict =
  /** The cap would move from `from` to `to`; `to` is the settled supply. */
  | { kind: "pinnable"; from: Units; to: Units }
  /** `queued` units sit in the relay, accepted but not yet posted. Pinning at the settled
   *  figure would put the cap below the real supply the moment they land; pinning at
   *  settled + queued is no better, because the relay may still park or reject them and
   *  the cap would then sit above the real supply. Neither figure is the truth yet, so
   *  the only safe move is to wait. Takes precedence over `nothingIssued`: "the queue
   *  is still open" is the reason the operator can act on. */
  | { kind: "queuedPending"; queued: Units }
  /** Nothing has landed on the ledger and nothing is in the relay either. */
  | { kind: "nothingIssued" }
  /** The cap already equals the settled supply. */
  | { kind: "alreadyPinned" };

export function pinCapVerdict(unitCap: Units, unitsOutstanding: Units, queuedUnits: Units): PinCapVerdict {
  if (queuedUnits > 0n) return { kind: "queuedPending", queued: queuedUnits };
  if (unitsOutstanding <= 0n) return { kind: "nothingIssued" };
  if (unitCap === unitsOutstanding) return { kind: "alreadyPinned" };
  return { kind: "pinnable", from: unitCap, to: unitsOutstanding };}
