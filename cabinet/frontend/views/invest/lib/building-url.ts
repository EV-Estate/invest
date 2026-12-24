import type { Locale } from "@evinvest/i18n";

const ESTATE_ORIGIN = "https://estate.evinvest.ltd";

/** The building's page on the estate site, which serves English without a locale segment. */
export function buildingUrl(slug: string, locale: Locale): string {
  const prefix = locale === "en" ? "" : `/${locale}`;
  return `${ESTATE_ORIGIN}${prefix}/buildings/${encodeURIComponent(slug)}`;
}
