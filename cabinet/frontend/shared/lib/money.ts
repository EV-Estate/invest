// The cabinet's one money module. An amount crosses the wire as a decimal string, becomes a
// bigint of base units at the border (the schemas in `shared/contracts`), and stays one until a
// formatter here writes it. No amount passes through a `number`: a float loses digits past
// 2^53, and at 18 decimals that is less than one hundredth of a USDT.
//
// Precision is a policy per unit of measure, not a per-screen choice, because the same
// amount used to render differently depending on which screen you were on:
//
//   summary money (USD)   exactly 2 dp  — a fund that rounds a P&L to the dollar reads
//                                         as an estimate rather than a statement
//   ledger money (USDT)   2–6 dp        — a wallet row has to show what actually moved
//   fund units (shares)   2–8 dp        — fractional shares read clearly
//   NAV per share         exactly 4 dp  — a NAV is a price; the day's move lives in the
//                                         fourth decimal
//
// Separators follow the reader's locale; the precision policy does not. A German reader
// sees "1.234,50" for the balance an English one sees as "1,234.50" — the same figure,
// and reading "1,234.50" with German separators is off by three orders of magnitude. What
// a locale is NOT allowed to touch is the unit: the "$" stays a bare "$" everywhere
// ("narrowSymbol", never "US$"/"$US"), the "%" is appended as-is, and a minus is always the
// Unicode one (U+2212), the plus sign's mirror: a hyphen is narrower and the sign column
// stops lining up. A figure that rounds to zero carries no sign: "+$0.00" claims a gain
// that did not happen.

import type { Locale } from "@evinvest/i18n";
import type { Tone } from "@evinvest/uikit";

// ── the types ─────────────────────────────────────────────────────

declare const unit: unique symbol;

/** Cash. 18 decimals, like every amount in the domain (`domain/src/money.rs`, CANONICAL_DECIMALS). */
export type Usdt = bigint & { readonly [unit]: "usdt" };
/** Shares of a fund, 18 decimals. */
export type Units = bigint & { readonly [unit]: "units" };
/** USDT per one unit, as the fund's operator posted it, 18 decimals. */
export type Nav = bigint & { readonly [unit]: "nav" };
/** USDT per one unit, as the order book trades it, 18 decimals. Not a NAV: a market moves it. */
export type Price = bigint & { readonly [unit]: "price" };
export type Money = Usdt | Units | Nav | Price;

export const DECIMALS = 18;
const ONE = 10n ** BigInt(DECIMALS);
/** The domain holds every amount in a u128. */
const U128_MAX = 2n ** 128n - 1n;

// The four doors from a bare bigint into a unit. Arithmetic on a branded value gives a bare
// bigint back, so a result has to say what it is before a formatter takes it.
export const asUsdt = (base: bigint): Usdt => base as Usdt;
export const asUnits = (base: bigint): Units => base as Units;
export const asNav = (base: bigint): Nav => base as Nav;
export const asPrice = (base: bigint): Price => base as Price;

// ── the wire ──────────────────────────────────────────────────────

const WIRE_DECIMAL = /^(-?)(\d+)(?:\.(\d{1,18}))?$/;

/** A wire decimal in base units, or `null` for anything the domain would not have written. */
export function fromWire(raw: string): bigint | null {
  const match = WIRE_DECIMAL.exec(raw);
  if (!match) return null;
  const [, sign, whole = "", fraction = ""] = match;
  const base = BigInt(whole) * ONE + BigInt(fraction.padEnd(DECIMALS, "0"));
  if (base > U128_MAX) return null;
  return sign ? -base : base;
}

/** The decimal string a request carries: no exponent, no grouping, no trailing zeros. */
export function toWire(value: bigint): string {
  const abs = value < 0n ? -value : value;
  const fraction = (abs % ONE).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  return `${value < 0n ? "-" : ""}${abs / ONE}${fraction && `.${fraction}`}`;
}

// ── what a person types ───────────────────────────────────────────

export type AmountProblem = "empty" | "not_a_number" | "too_many_decimals" | "negative" | "zero" | "above_limit";
export type ParsedAmount<T extends Money> = { ok: true; value: T } | { ok: false; reason: AmountProblem };

interface AmountRules<T extends Money> {
  /** The largest amount this field admits, itself included. */
  limit?: T;
  /** Fewer than the domain's 18 where the unit is coarser. */
  maxDecimals?: number;
}

// A comma is refused, not guessed: "1,000" is a thousand to one reader and one to another.
const TYPED_DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?$/;

function parseAmount<T extends Money>(raw: string, rules: AmountRules<T>, as: (base: bigint) => T): ParsedAmount<T> {
  const text = raw.trim();
  if (text === "") return { ok: false, reason: "empty" };
  const match = TYPED_DECIMAL.exec(text);
  const [, sign = "", whole = "", fraction = ""] = match ?? [];
  if (!match || whole + fraction === "") return { ok: false, reason: "not_a_number" };
  if (fraction.length > (rules.maxDecimals ?? DECIMALS)) return { ok: false, reason: "too_many_decimals" };
  const base = BigInt(whole || "0") * ONE + BigInt(fraction.padEnd(DECIMALS, "0"));
  if (base === 0n) return { ok: false, reason: "zero" };
  if (sign === "-") return { ok: false, reason: "negative" };
  if (base > (rules.limit ?? U128_MAX)) return { ok: false, reason: "above_limit" };
  return { ok: true, value: as(base) };
}

export const parseUsdt = (raw: string, rules: AmountRules<Usdt> = {}): ParsedAmount<Usdt> => parseAmount(raw, rules, asUsdt);
export const parseUnits = (raw: string, rules: AmountRules<Units> = {}): ParsedAmount<Units> => parseAmount(raw, rules, asUnits);
export const parsePrice = (raw: string, rules: AmountRules<Price> = {}): ParsedAmount<Price> => parseAmount(raw, rules, asPrice);

// ── arithmetic between units ──────────────────────────────────────

/** `units × price`, floored to a base unit the way the domain does (`Nav::value`). */
export const cashFor = (units: Units, price: Nav | Price): Usdt => asUsdt((units * price) / ONE);

/** How many units `cash` buys, floored the way the domain does (`Shares::from_cash`); `null` at a zero price. */
export const unitsFor = (cash: Usdt, price: Nav | Price): Units | null => (price > 0n ? asUnits((cash * ONE) / price) : null);

/** The NAV that `assets` spread over `units` makes; `null` with no units. */
export const navFor = (assets: Usdt, units: Units): Nav | null => (units > 0n ? asNav((assets * ONE) / units) : null);

/** `a - b`, or zero when `b` is larger. */
export const less = (a: bigint, b: bigint): bigint => (a > b ? a - b : 0n);

/** `part` as a percent of `whole`, to the basis point; `null` when there is no whole. */
export function ratioPct(part: bigint, whole: bigint): number | null {
  return whole > 0n ? Number((part * 10_000n) / whole) / 100 : null;
}

// What fraction of `cap` is taken by `issued`, 0–1, for a progress bar.
//
// The scale is 1e12 rather than basis points because these caps are large: one unit of a
// hundred-million-unit fund is 1e-8, which basis-point division floors to a flat zero.
// That is fine for a bar (it is invisible either way) and wrong for anything that asks
// this function a question about a small holding.
const CAP_FRACTION_SCALE = 1_000_000_000_000n;

export function fractionOfCap(issued: Units, cap: Units): number {
  if (cap <= 0n) return 0;
  if (issued >= cap) return 1;
  return Number((issued * CAP_FRACTION_SCALE) / cap) / Number(CAP_FRACTION_SCALE);
}

// One holder class's share of a supply, in the basis points `pct()` (`./rate`) renders —
// "Company stake 12.5%" on the product card, the holders split on the admin panel. The
// floor to a whole basis point is deliberate, since a stake under 0.01% of the fund reads
// as 0% and should.
export function shareBps(part: Units, whole: Units): number {
  if (part <= 0n || whole <= 0n) return 0;
  if (part >= whole) return 10_000;
  return Number((part * 10_000n) / whole);
}

/** A coordinate for a plotting engine, which only takes floats. Never a figure to read. */
export const toPlotNumber = (value: Money): number => Number(value) / Number(ONE);

/** A coordinate the engine chose (an axis tick, a crosshair) as an amount to label it with.
 *  Six decimals, the most `formatUsdt` writes; the engine's float holds no more. */
export const fromPlotNumber = (value: number): Usdt => asUsdt(BigInt(Math.round(value * 1e6)) * 10n ** BigInt(DECIMALS - 6));

/** The number ICU picks a plural form by. The text beside it carries the exact figure, so
 *  this only has to land in the right category: whole, or not, and the last digits. */
export function pluralCount(units: Units): number {
  const whole = units / ONE;
  const small = whole > 1_000_000n ? (whole % 1_000_000n) + 1_000_000n : whole;
  return Number(small) + (units % ONE === 0n ? 0 : 0.5);
}

// ── the formatter ─────────────────────────────────────────────────

/** The locale a formatter falls back to when no reader is known: tests, server paths. */
export const DEFAULT_MONEY_LOCALE: Locale = "en";

// What `en` means to `Intl` here is `en-US`. (Dates map `en` to `en-GB` in
// `shared/lib/intl-locale.ts` — a different convention for a different unit.)
function intlTag(locale: Locale): string {
  return locale === "en" ? "en-US" : locale;
}

// `Intl.NumberFormat` is expensive to construct — hundreds of microseconds and a fresh
// locale-data lookup each time — and the order book, the tape and the holders table call
// these formatters per row on every tick. One instance per (locale, options) pair, built on
// first use and kept for the life of the module; the key space is five locales times a
// handful of option shapes, so the cache never needs eviction.
const FORMATTERS = new Map<string, Intl.NumberFormat>();

function numberFormat(locale: Locale, key: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const cacheKey = `${locale}|${key}`;
  let f = FORMATTERS.get(cacheKey);
  if (!f) {
    f = new Intl.NumberFormat(intlTag(locale), options);
    FORMATTERS.set(cacheKey, f);
  }
  return f;
}

interface Affixes {
  before: string;
  point: string;
  after: string;
}
const AFFIXES = new Map<string, Affixes>();

/** Where the locale puts the "$" and which decimal separator it writes. */
function affixes(locale: Locale, dollar: boolean): Affixes {
  const key = `${locale}|${dollar}`;
  let found = AFFIXES.get(key);
  if (!found) {
    const options: Intl.NumberFormatOptions = dollar ? { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" } : { minimumFractionDigits: 1 };
    const parts = numberFormat(locale, dollar ? "probe-usd" : "probe", options).formatToParts(1.5);
    const text = (from: number, to?: number) => parts.slice(from, to).map((p) => p.value).join("");
    found = {
      before: text(0, parts.findIndex((p) => p.type === "integer")),
      point: parts.find((p) => p.type === "decimal")?.value ?? ".",
      after: text(parts.findIndex((p) => p.type === "fraction") + 1),
    };
    AFFIXES.set(key, found);
  }
  return found;
}

interface Precision {
  min: number;
  max: number;
  /** A leading "+" on a gain. */
  signed?: boolean;
  dollar?: boolean;
}

/** Base units on screen: rounded half away from zero, grouped, signed. All in bigint. */
function format(value: bigint, { min, max, signed = false, dollar = false }: Precision, locale: Locale): string {
  const step = 10n ** BigInt(DECIMALS - max);
  const abs = value < 0n ? -value : value;
  const rounded = (abs + step / 2n) / step;
  const scale = 10n ** BigInt(max);
  const digits = max === 0 ? "" : (rounded % scale).toString().padStart(max, "0").replace(/0+$/, "").padEnd(min, "0");
  const sign = rounded === 0n ? "" : value < 0n ? "−" : signed ? "+" : "";
  const { before, point, after } = affixes(locale, dollar);
  const whole = numberFormat(locale, "whole", { maximumFractionDigits: 0 }).format(rounded / scale);
  return `${sign}${before}${whole}${digits && point + digits}${after}`;
}

/** Summary money: "$48,250.00", "$1,234.56". Dashboards, profile and the treasury bank line. */
export function formatUsd(value: Usdt, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return format(value, { min: 2, max: 2, dollar: true }, locale);
}

/** The same figure without the currency symbol, for columns that name the unit elsewhere. */
export function formatAmount(value: Usdt, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return format(value, { min: 2, max: 2 }, locale);
}

/** Signed summary money: "+$84.83" / "−$540.00" / "$0.00". */
export function formatSignedUsd(value: Usdt, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return format(value, { min: 2, max: 2, dollar: true, signed: true }, locale);
}

/** NAV per share: "$1.0423" (Figma `cabinet/invest`). */
export function formatNav(value: Nav, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return format(value, { min: 4, max: 4, dollar: true }, locale);
}

/**
 * An amount with every digit it has: "1,234.50", "0.000000000000000001".
 *
 * For a figure the reader is *authorizing* rather than comparing: the other formatters
 * round, and an approval screen that rounds is an approval of something else.
 */
export function formatExactUsdt(value: Usdt, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return format(value, { min: 2, max: DECIMALS }, locale);
}

/** Every digit of a unit count, for a figure the reader is authorizing. */
export function formatExactUnits(value: Units, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return format(value, { min: 2, max: DECIMALS }, locale);
}

/** Ledger USDT: "1,234.50", "0.000001". No currency symbol — the unit is spelled out. */
export function formatUsdt(value: Usdt | Nav | Price, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return format(value, { min: 2, max: 6 }, locale);
}

/** Signed USDT (P&L): "+1,234.50" / "−5.00" / "0.00". */
export function formatSignedUsdt(value: Usdt, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return format(value, { min: 2, max: 6, signed: true }, locale);
}

/** Fund units: "12.50", "0.12345679". No suffix. */
export function formatUnits(value: Units, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return format(value, { min: 2, max: 8 }, locale);
}

const COMPACT = [
  [3, "K"],
  [6, "M"],
  [9, "B"],
  [12, "T"],
] as const;

// Unit counts get large — a hundred-million-unit cap is unreadable written out, and the
// figure it is compared against has to be readable at the same glance. Compacts to 3
// significant figures ("21M", "940K", "1.5B") and only above a thousand, so a fund
// sized to 500 units still reads as "500".
export function compactUnits(value: Units, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  if (value < 1000n * ONE) return formatUnits(value, locale);
  for (const [power, suffix] of COMPACT) {
    const scaled = value / 10n ** BigInt(power);
    const max = scaled >= 100n * ONE ? 0 : scaled >= 10n * ONE ? 1 : 2;
    // 999,999 rounds to a thousand thousands: the next suffix writes that as one million.
    const carries = scaled + ONE / 2n >= 1000n * ONE;
    if (!carries || suffix === "T") return `${format(scaled, { min: 0, max }, locale)}${suffix}`;
  }
  return formatUnits(value, locale);
}

// ── gain or loss ──────────────────────────────────────────────────

// A signed figure is one of three things to the eye, and every investor screen colours
// them the same way: `positive` for a gain, `accent-error` for a loss, and the plain ink for
// a flat figure. A zero drawn green is the bug this exists to close.
export type Valence = "gain" | "loss" | "flat";

export function valence(value: number | bigint): Valence {
  if (value < 0) return "loss";
  return value > 0 ? "gain" : "flat";
}

/** The text colour of each valence — for a caller that already holds the valence. */
export const VALENCE_CLASS: Readonly<Record<Valence, string>> = { gain: "text-positive", loss: "text-accent-error", flat: "text-ink" };
/** The same pair as a kit tone, for a badge carrying a signed figure. */
export const VALENCE_TONE: Readonly<Record<Valence, Tone>> = { gain: "positive", loss: "error", flat: "neutral" };

/** The text colour for a signed figure — the one gain/loss pair, neutral at zero. */
export function valenceClass(value: number | bigint): string {
  return VALENCE_CLASS[valence(value)];
}

// ── percentages and counts: ratios, not amounts ───────────────────

/** Signed percentage: "+4.2%" / "−1.8%" / "0.0%". The "%" is appended rather than left to
 *  `Intl`'s percent style, which pads it with a locale space ("4,2 %") that the figures
 *  beside it do not use. */
export function formatPct(value: number, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  const digits = numberFormat(locale, "pct", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(value));
  const sign = !/[1-9]/.test(digits) ? "" : value < 0 ? "−" : "+";
  return `${sign}${digits}%`;
}

/** An unsigned percentage in the locale's own percent form — "16.4%" / "16,4 %" (the space
 *  is Intl's NBSP). The form the landing writes its headline figures in, unlike `formatPct`,
 *  whose "%" hugs the digits to match the signed money beside it. */
export function formatPlainPct(value: number, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return numberFormat(locale, "pct-plain", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value / 100);
}

/** A whole number in the locale's digits and grouping — "1,000" / "1 000". */
export function formatWhole(value: number, locale: Locale = DEFAULT_MONEY_LOCALE): string {
  return numberFormat(locale, "whole", { maximumFractionDigits: 0 }).format(value);
}

// ── addresses ─────────────────────────────────────────────────────

// How much of an address survives truncation. The wallet (the default) keeps enough of a
// deposit address to check it against a wallet app; the dashboard's activity lines have
// far less room and cut harder. `min` rides along because each screen also picked its own
// length below which an address is left whole.
export interface AddressCut {
  head?: number;
  tail?: number;
  min?: number;
}

export function shortAddress(address: string | undefined, cut: AddressCut = {}): string {
  const { head = 8, tail = 6, min = 18 } = cut;
  if (!address) return "—";
  return address.length > min ? `${address.slice(0, head)}…${address.slice(-tail)}` : address;
}
