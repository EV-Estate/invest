// How the BFF spells a value, one schema per kind of value. A decimal becomes the unit it
// measures here, once, so nothing past the border holds an amount as text.

import * as z from "zod/mini";

import { asNav, asPrice, asUnits, asUsdt, fromWire, type Money } from "../lib/money";

function decimal<T extends Money>(as: (base: bigint) => T, signed = false) {
  return z.pipe(
    z.string(),
    z.transform((raw, ctx): T => {
      const base = fromWire(raw);
      if (base === null || (!signed && base < 0n)) {
        ctx.issues.push({ code: "custom", message: "not an amount", input: raw });
        return z.NEVER;
      }
      return as(base);
    }),
  );
}

/** `""` is the BFF's word for a figure that does not exist yet: `null` here, never zero. */
function orBlank<T extends Money>(amount: z.ZodMiniType<T, string>) {
  return z.union([
    z.pipe(
      z.literal(""),
      z.transform(() => null),
    ),
    amount,
  ]);
}

export const usdt = decimal(asUsdt);
export const signedUsdt = decimal(asUsdt, true);
export const units = decimal(asUnits);
export const nav = decimal(asNav);
export const price = decimal(asPrice);

export const usdtOrBlank = orBlank(usdt);
export const navOrBlank = orBlank(nav);
export const priceOrBlank = orBlank(price);

/** A signed percent, a ratio and not an amount: `"-2.5"`, `""` when there is none. */
export const percentOrBlank = z.pipe(
  z.string().check(z.regex(/^(-?\d+(\.\d+)?)?$/)),
  z.transform((raw) => (raw === "" ? null : Number(raw))),
);

/** Unix seconds; `"0"` where the moment has not come. */
export const stamp = z.string().check(z.regex(/^\d+$/));
/** A uint64 that only grows. */
export const revision = z.string().check(z.regex(/^\d+$/));

/** A vocabulary the plane may extend: a word this build does not name is kept, not refused. */
export const openWord = <T extends string>() => z.custom<T | (string & {})>((value) => typeof value === "string");

/** Next to every paged list; `null` on the last page. Opaque. */
export const nextCursor = z.nullable(z.string());
