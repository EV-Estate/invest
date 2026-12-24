import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { propertyExposureResource } from "@/entities/fund/model/property-resource";
import { propertyExposureSchema } from "@/shared/contracts/property";
import type { Usdt } from "@/shared/lib/money";
import { defineResource, resetResourcesForTests, revalidateTag } from "@/shared/lib/resource";
import { buildingUrl } from "@/views/invest/lib/building-url";
import { shownExposure } from "@/views/invest/lib/exposure";

const item = { building_slug: "tms", name: "TMS", weight: "0.2500", value: "320.312500000000000001", as_of: "2026-12-24" };
const answer = (over: Record<string, unknown> = {}) => ({ service: "quy-nhon", items: [{ ...item, ...over }] });

describe("property exposure", () => {
  it("should read the weight as a fraction and the value to the last digit", () => {
    const [parsed] = propertyExposureSchema.parse(answer()).items;

    expect(parsed?.weight).toBe(0.25);
    expect(parsed?.value).toBe(320312500000000000001n);
  });

  it.each([
    ["a slug that leaves its path", { building_slug: "../admin" }],
    ["a weight that is not a decimal", { weight: "a quarter" }],
    ["a negative value", { value: "-1" }],
  ])("should refuse %s", (_what, over) => {
    expect(propertyExposureSchema.safeParse(answer(over)).success).toBe(false);
  });

  it.each([
    ["en", "https://estate.evinvest.ltd/buildings/tms"],
    ["ru", "https://estate.evinvest.ltd/ru/buildings/tms"],
  ] as const)("should link the %s reader to the building", (locale, url) => {
    expect(buildingUrl("tms", locale)).toBe(url);
  });
});

describe("the exposure on screen", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {});
    resetResourcesForTests();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("should be withdrawn once a re-read fails, though the cache keeps the old answer", async () => {
    let down = false;
    const read = defineResource({
      name: "exposure",
      fetch: async () => {
        if (down) throw new Error("analytics is down");
        return answer();
      },
      tags: ["positions"],
    });
    let last: Parameters<typeof shownExposure>[0] = { data: undefined, error: null };
    const stop = read.watch((snapshot) => {
      last = snapshot.data ? { data: propertyExposureSchema.parse(snapshot.data), error: snapshot.error } : { data: undefined, error: snapshot.error };
    });
    await read.read();
    expect(shownExposure(last)).toHaveLength(1);

    down = true;
    revalidateTag("positions");
    await vi.waitFor(() => expect(last.error).not.toBeNull());

    expect(last.data).toBeDefined();
    expect(shownExposure(last)).toBeUndefined();
    stop();
  });

  it("should be read anew when the holding's value changes", () => {
    expect(propertyExposureResource.keyOf("quy-nhon", 1n as Usdt)).not.toBe(propertyExposureResource.keyOf("quy-nhon", 2n as Usdt));
  });
});
