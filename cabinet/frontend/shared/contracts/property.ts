// `GET /api/funds/property-exposure?service=` — the buildings behind a holding, as the BFF
// joins them from analytics. A 503 means analytics is down.

import * as z from "zod/mini";

import { usdt } from "./wire";

export const propertyExposureSchema = z.object({
  service: z.string(),
  items: z.array(
    z.object({
      // It goes into a link to another site: a slug and nothing that could leave its path.
      building_slug: z.string().check(z.regex(/^[a-z0-9-]+$/)),
      name: z.string(),
      /** The fraction of the fund, "0.2500". */
      weight: z.pipe(
        z.string().check(z.regex(/^\d+(\.\d+)?$/)),
        z.transform((raw) => Number(raw)),
      ),
      /** The position's value times the weight. */
      value: usdt,
      /** "2026-12-24". */
      as_of: z.string(),
    }),
  ),
});
export type PropertyExposure = z.infer<typeof propertyExposureSchema>;
