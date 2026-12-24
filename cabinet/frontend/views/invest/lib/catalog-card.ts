// What a catalog card says about a product — the CTA it offers and the liquidity terms it
// states — decided once, pure, and away from React so the rules can be run as tests.
//
// The card used to say "Invest" on every product, including one the caller could only
// look at and one that had issued its whole supply. Each of those clicks landed on a page
// whose first sentence was a refusal; the card now says the refusal's way out instead.

import type { FundNav } from "@/shared/contracts";
import { heldPosition, isClosed, isInKind, isLocked, type Product } from "@/views/invest/lib/product";

/**
 * The one action a card offers.
 *
 *  · `manage`  — the caller holds units: the page is where they redeem or add.
 *  · `view`    — nothing to promise from here (closed, full with no book, or unread); the page explains.
 *  · `locked`  — an operator holds the product below `invest` for this caller.
 *  · `trade`   — the supply is fully issued and a book is open: the only way in.
 *  · `invest`  — open, and open to this caller.
 */
export type CardCta = "manage" | "view" | "locked" | "trade" | "invest";

export interface CardInputs {
  product: Product;
  /** `undefined` while unread: without it nobody can say whether units are left to buy. */
  nav: FundNav | undefined;
  /** The book policy's `book_open`; `undefined` while unread, which offers no trade rather
   *  than a trade the terminal would refuse. */
  bookOpen: boolean | undefined;
}

/**
 * Order is the same as `blockedReasonKey`: a holding is a fact that outranks every gate; an
 * operator's lock is a gate placed on purpose; a full cap comes last because it is a market
 * condition rather than a rule about anyone. Identity verification is not a gate here: it is
 * banking's, which refuses an unverified subscriber's cash and fails the subscription.
 */
export function cardCta({ product, nav, bookOpen }: CardInputs): CardCta {
  if (heldPosition(product)) return "manage";
  if (isClosed(product)) return "view";
  if (isLocked(product)) return "locked";
  if (!nav) return "view";
  if (nav.remaining_capacity <= 0n) return bookOpen ? "trade" : "view";
  return "invest";
}

/**
 * How a holder gets their money back.
 *
 * An in-kind product's units stand for an asset the fund holds no cash for, so `Redeem`
 * is refused whatever the book is doing — its exit is the book, open or not yet. A
 * cash-backed product redeems at NAV through the queue, and a book, where one is open,
 * is the second door rather than a replacement for the first.
 */
export type Liquidity = "navQueued" | "navOrBook" | "book";

export function liquidity(product: Product, bookOpen: boolean): Liquidity {
  if (isInKind(product)) return "book";
  return bookOpen ? "navOrBook" : "navQueued";
}
