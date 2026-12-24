import type { Redemption } from "@/shared/contracts";

const SHOWN = 5;

/** Every redemption that can still be cancelled — the product page is where that is done —
 *  and the newest of the others while there is room. */
export function shownRedemptions(newestFirst: Redemption[]): Redemption[] {
  let room = SHOWN - newestFirst.filter((r) => r.state === "queued").length;
  return newestFirst.filter((r) => r.state === "queued" || room-- > 0);
}
