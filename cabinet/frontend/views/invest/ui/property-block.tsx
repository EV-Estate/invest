"use client";

// The buildings the fund is invested in, as the caller's share of each. Extra to the holding:
// while the read has nothing to show — down, empty, or still on its way — the block is absent
// and the position stands on its own.

import { useLocale, useT } from "@evinvest/i18n/react";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@evinvest/uikit";
import { ExternalLink } from "lucide-react";

import { propertyExposureResource } from "@/entities/fund/model/property-resource";
import { formatCalendarDate } from "@/shared/lib/datetime";
import { formatPlainPct, formatUsdt, type Usdt } from "@/shared/lib/money";
import { useResource } from "@/shared/lib/resource";
import { Panel } from "@/shared/ui/panel";
import { buildingUrl } from "@/views/invest/lib/building-url";
import { shownExposure } from "@/views/invest/lib/exposure";

export function PropertyBlock({ service, holding }: { service: string; holding: Usdt }) {
  const t = useT();
  const locale = useLocale();
  const items = shownExposure(useResource(propertyExposureResource, service, holding));
  if (!items?.length) return null;
  return (
    <Panel title={t("property.title", "Property behind your units")} description={t("property.sub", "An indirect share through the fund. You hold units of the fund, not a part of any building.")}>
      <ItemGroup className="gap-2">
        {items.map((item) => (
          <Item key={item.building_slug} asChild variant="outline" size="sm">
            <a href={buildingUrl(item.building_slug, locale)} target="_blank" rel="noopener">
              <ItemContent className="min-w-0">
                <ItemTitle className="wrap-anywhere">
                  {item.name}
                  <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                  <span className="sr-only">{t("property.newTab", "(opens in a new tab)")}</span>
                </ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {t("property.weight", "{pct} of the fund, as of {date}", { pct: formatPlainPct(item.weight * 100, locale), date: formatCalendarDate(item.as_of, locale) })}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="min-w-0 flex-col items-end gap-0 text-right wrap-anywhere">
                <span className="text-sm font-medium tabular-nums">{formatUsdt(item.value, locale)} USDT</span>
                <span className="text-xs text-ink-soft">{t("property.value", "your indirect share")}</span>
              </ItemActions>
            </a>
          </Item>
        ))}
      </ItemGroup>
    </Panel>
  );
}
