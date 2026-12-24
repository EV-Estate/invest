// Display helpers for the terminal. Prices and sizes are decimal strings and go through
// the cabinet's one money module; what is added here is the two shapes a terminal needs
// that no other screen does — a clock for the tape and a signed percent for the ticker.

import type { Locale } from "@evinvest/i18n";

import { intlLocale } from "@/shared/lib/intl-locale";
import { unixStampToDate } from "@/shared/lib/unix-stamp";

export { formatUnits, formatUsdt } from "@/shared/lib/money";

/** "14:03:27" — the tape's clock. Seconds matter on a tape; the date does not. */
export function formatClock(at: string, locale: Locale): string {
  const date = unixStampToDate(at);
  if (!date) return "—";
  return date.toLocaleTimeString(intlLocale(locale), { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** "12 Mar, 14:03" — for the order and fill tables, where the day matters too. */
export function formatWhen(at: string, locale: Locale): string {
  const date = unixStampToDate(at);
  if (!date) return "—";
  return date.toLocaleString(intlLocale(locale), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * A signed percent, "−2.50%". The Unicode minus is the plus sign's mirror, as in
 * `formatSignedUsd`. `null` is "no trade to compare against", a dash and not a zero move.
 */
export function formatChange(value: number | null): string {
  if (value === null) return "—";
  const digits = Math.abs(value).toFixed(2);
  const sign = Number(digits) === 0 ? "" : value < 0 ? "−" : "+";
  return `${sign}${digits}%`;
}
