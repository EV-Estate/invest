"use client";

import { fetchPropertyExposure } from "@/entities/fund/api/property-client";
import { TAG } from "@/shared/lib/cache-tags";
import type { Usdt } from "@/shared/lib/money";
import { defineResource } from "@/shared/lib/resource";

// Keyed by the holding's value as well: the answer is a share of it, so a holding that has
// moved (a deal, a new mark) is read anew and the old share is not shown meanwhile.
export const propertyExposureResource = defineResource({
  name: "fund.propertyExposure",
  fetch: (...[service]: [service: string, holding: Usdt]) => fetchPropertyExposure(service),
  key: (service, holding) => `${service}:${holding}`,
  tags: [TAG.positions],
  enabled: (service) => service.trim().length > 0,
});
