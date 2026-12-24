// The book-terms form's model: the policy as the operator edits it, whether it can be
// sent, and the exact wire body it becomes. Pure and React-free, like `./issuance`.
//
// Rates are edited as percents and sent as basis points through `toBps` — the one
// conversion the cabinet allows (`shared/lib/rate.ts`). The three "advanced" fields are
// OPTIONAL on the wire: absent means "keep the hub's value", so an untouched field is left
// out of the body rather than sent as an empty string the hub would refuse.

import type { Allocation } from "@/shared/contracts/admin";
import type { BookPolicy, SetBookPolicyBody } from "@/shared/contracts/book";

import { parsePrice, parseUnits, type ParsedAmount, type Price, toWire, type Units } from "@/shared/lib/money";
import { toBps, toPercentInput } from "../../../../shared/lib/rate.ts";
import { backingOf } from "./backing.ts";

export interface BookPolicyDraft {
  open: boolean;
  /** Percent, as typed: "0.25". */
  takerFeePct: string;
  /** Decimal USDT; empty = leave as is. */
  tick: string;
  /** Decimal units; empty = leave as is. */
  lot: string;
  /** Percent; empty = leave as is. */
  slippagePct: string;
  /** The operator's tick that units the fund holds no cash for may trade anyway. */
  allowUnbackedTrading: boolean;
}

/** Zero is the hub's "unset", shown as the empty field it means. */
const orEmpty = (value: Price | Units): string => (value > 0n ? toWire(value) : "");

/** The form seeded from the policy as it stands — every field shown, so what is saved is
 *  what the operator read. An advanced term the hub has not set is an EMPTY field, not
 *  "0": empty is what the body leaves out, and leaving it out is what keeps it unset. */
export function bookPolicyDraft(policy: BookPolicy): BookPolicyDraft {
  return {
    open: policy.book_open,
    takerFeePct: toPercentInput(policy.taker_fee_bps),
    tick: orEmpty(policy.price_tick),
    lot: orEmpty(policy.lot_size),
    slippagePct: policy.market_slippage_bps ? toPercentInput(policy.market_slippage_bps) : "",
    allowUnbackedTrading: policy.allow_unbacked_trading,
  };
}

/** Whether the hub would answer this draft with a 412: an open book on a product held
 *  `in_kind` needs the acknowledgement. Decided here so the form can say so before the
 *  submit, beside the tick that clears it, instead of relaying the refusal afterwards. */
export function needsAcknowledgement(draft: Pick<BookPolicyDraft, "open" | "allowUnbackedTrading">, allocation: Pick<Allocation, "backing">): boolean {
  return draft.open && backingOf(allocation) === "in_kind" && !draft.allowUnbackedTrading;
}

/** Whether any advanced term is actually set: the hub spells "unset" as zero. */
export function hasAdvancedTerms(policy: BookPolicy): boolean {
  return policy.price_tick > 0n || policy.lot_size > 0n || policy.market_slippage_bps > 0;
}

export type BookPolicyProblem = "fee" | "tick" | "lot" | "slippage";

const MAX_BPS = 10_000;

/** A step as the body carries it, zero included ("unset"), or `null` when it does not parse. */
function stepWire(typed: ParsedAmount<Price> | ParsedAmount<Units>): string | null {
  if (typed.ok) return toWire(typed.value);
  return typed.reason === "zero" ? "0" : null;
}
const tickWire = (raw: string): string | null => stepWire(parsePrice(raw));
const lotWire = (raw: string): string | null => stepWire(parseUnits(raw));

/** A rate field → bps, or `null` when it is not a percent within 0..100. */
function bps(raw: string): number | null {
  const value = toBps(raw);
  return value === null || value > MAX_BPS ? null : value;
}

export function bookPolicyProblem(draft: BookPolicyDraft): BookPolicyProblem | null {
  if (bps(draft.takerFeePct) === null) return "fee";
  if (draft.tick.trim() !== "" && tickWire(draft.tick) === null) return "tick";
  if (draft.lot.trim() !== "" && lotWire(draft.lot) === null) return "lot";
  if (draft.slippagePct.trim() !== "" && bps(draft.slippagePct) === null) return "slippage";
  return null;
}

export function setBookPolicyBody(service: string, draft: BookPolicyDraft): SetBookPolicyBody | null {
  if (bookPolicyProblem(draft) !== null) return null;
  const slippage = draft.slippagePct.trim() === "" ? undefined : (bps(draft.slippagePct) ?? undefined);
  const tick = tickWire(draft.tick);
  const lot = lotWire(draft.lot);
  return {
    service,
    book_open: draft.open,
    taker_fee_bps: bps(draft.takerFeePct) ?? 0,
    allow_unbacked_trading: draft.allowUnbackedTrading,
    ...(tick === null ? {} : { price_tick: tick }),
    ...(lot === null ? {} : { lot_size: lot }),
    ...(slippage === undefined ? {} : { market_slippage_bps: slippage }),
  };
}
