// The account that pays for a product — `/api/account*` — as the invest BFF emits it
// (`cabinet/backend/src/dto.rs`, the `product accounts` section): the only money invest
// spends on it, and the mandate (the caller's capped permission) that lets it.

import * as z from "zod/mini";

import { openWord, stamp, usdt } from "./wire";

type MandateOperation = "reserve" | "book_fill" | "charge" | "spill";

export const mandateSchema = z.object({
  id: z.string(),
  operations: z.array(openWord<MandateOperation>()),
  cap_per_op: usdt,
  cap_24h: usdt,
  cap_outstanding: usdt,
  /** Drawn in the rolling 24 hours. */
  used_24h: usdt,
  /** Held by invest now. */
  outstanding: usdt,
  /** `null` until revoked. */
  expires_at: z.nullable(stamp),
});
export type Mandate = z.infer<typeof mandateSchema>;

export const mandateTermsSchema = z.object({
  operations: z.array(openWord<MandateOperation>()),
  cap_per_op: usdt,
  cap_24h: usdt,
  cap_outstanding: usdt,
  /** What fills of the caller's buy orders may pay to sellers in 24 hours. */
  cap_book_fill_24h: usdt,
});
export type MandateTerms = z.infer<typeof mandateTermsSchema>;

export const accountSchema = z.object({
  /** Whose account it is: `invest` for most products, `sa` for `service_arb`. */
  account_scope: openWord<"invest" | "sa">(),
  /** `incomplete`: there is a mandate, but it lacks an operation invest needs. `no_access`:
   *  invest may read no account of this scope, so nothing about it is known. */
  mandate_state: z.enum(["no_access", "required", "incomplete", "active"]),
  /** `null` when banking tells no balance. Unknown, never zero. */
  balance: z.nullable(z.object({ available: usdt, held: usdt })),
  mandate: z.nullable(mandateSchema),
  /** What a request would ask for. `null` when invest cannot ask: no caps are configured, or
   *  the account is of another scope. */
  terms: z.nullable(mandateTermsSchema),
});
export type Account = z.infer<typeof accountSchema>;

export const mandateRequestSchema = z.object({
  request_id: z.string(),
  /** A page of evinvest.ltd, outside the cabinet. */
  grant_url: z.string(),
  /** Until when that page works. */
  expires_at: stamp,
});
export type MandateRequest = z.infer<typeof mandateRequestSchema>;
