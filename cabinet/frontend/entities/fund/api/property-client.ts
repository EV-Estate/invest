import { getJson } from "@/shared/lib/api-client";
import { type PropertyExposure, propertyExposureSchema } from "@/shared/contracts/property";

export function fetchPropertyExposure(service: string): Promise<PropertyExposure> {
  return getJson(`/api/funds/property-exposure?service=${encodeURIComponent(service)}`, propertyExposureSchema);
}
