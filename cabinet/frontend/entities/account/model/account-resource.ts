"use client";

// The account that pays for a product, cached once for every screen that shows it. Read per
// product, because the BFF and not the cabinet knows which scope pays for which. Personal, so
// it is never mirrored to storage. Every deal that holds or frees cash names `TAG.account`.

import { fetchAccount } from "@/entities/account/api/account-client";
import { TAG } from "@/shared/lib/cache-tags";
import { defineResource } from "@/shared/lib/resource";

export const accountResource = defineResource({
  name: "account",
  fetch: fetchAccount,
  key: (service) => service,
  tags: [TAG.account],
  enabled: (service) => service.trim().length > 0,
});
