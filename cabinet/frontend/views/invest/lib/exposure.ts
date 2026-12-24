import type { PropertyExposure } from "@/shared/contracts/property";

/** The cache keeps the last answer beside a failed re-read, and a share of a holding that has
 *  moved since is worse than none. */
export function shownExposure({ data, error }: { data: PropertyExposure | undefined; error: Error | null }): PropertyExposure["items"] | undefined {
  return error === null ? data?.items : undefined;
}
