import { describe, expect, it } from "vitest";

import { propertyExposureSchema } from "@/shared/contracts/property";
import { buildingUrl } from "@/views/invest/lib/building-url";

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
