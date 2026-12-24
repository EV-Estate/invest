// What the subscribe form can tell before the click. The hub is authoritative on every
// one of these refusals; stating them here turns "Subscription failed" after the submit
// into a sentence, and a way out, before it (#396).

import type { FundNav } from "@/shared/contracts";
import { type AmountProblem, parseUsdt, type Units, unitsFor, type Usdt } from "@/shared/lib/money";

/**
 * Why the amount as typed cannot go through, in the order the reader can act on it: what was
 * typed, then the fund's own ceiling, then an amount too small to mint a single unit. The
 * balance is not among them — cash is banking's, unread here, and banking's hold refuses a
 * shortfall.
 */
export type SubscribeIssue = Exclude<AmountProblem, "empty"> | "overCap" | "dust";

export interface SubscribeCheck {
  /** What the form sends; `null` while the text is not an amount. */
  cash: Usdt | null;
  /** Units the amount buys, floored as the hub floors; `null` while there is no amount or no mark. */
  preview: Units | null;
  /** Units left under the cap — `remaining_capacity` already nets off in-flight mints. */
  headroom: Units;
  issue: SubscribeIssue | null;
}

export function checkSubscribe({ amount, nav }: { amount: string; nav: FundNav }): SubscribeCheck {
  const headroom = nav.remaining_capacity;
  const typed = parseUsdt(amount);
  if (!typed.ok) return { cash: null, preview: null, headroom, issue: typed.reason === "empty" ? null : typed.reason };
  const preview = unitsFor(typed.value, nav.nav);
  const issue = preview === null ? null : preview > headroom ? "overCap" : preview === 0n ? "dust" : null;
  return { cash: typed.value, preview, headroom, issue };
}

/** The amount to submit: one that buys units, with no stated reason against it. */
export function submittable(check: SubscribeCheck): Usdt | null {
  return check.preview !== null && check.issue === null ? check.cash : null;
}
