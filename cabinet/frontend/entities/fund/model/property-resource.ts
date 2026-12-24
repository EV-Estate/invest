"use client";

import { fetchPropertyExposure } from "@/entities/fund/api/property-client";
import { TAG } from "@/shared/lib/cache-tags";
import { defineResource } from "@/shared/lib/resource";

// Tagged with the positions: the value is a share of the holding and moves with it.
export const propertyExposureResource = defineResource({
  name: "fund.propertyExposure",
  fetch: fetchPropertyExposure,
  key: (service) => service,
  revalidate: 300,
  tags: [TAG.positions],
  enabled: (service) => service.trim().length > 0,
});
