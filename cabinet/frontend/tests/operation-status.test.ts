import { describe, expect, it } from "vitest";

import { isOpenStatus, redemptionStatus, subscriptionStatus } from "@/entities/fund/lib/operation-status";
import { loadedPages, withPage } from "@/views/statement/lib/pages";

describe("operation status", () => {
  it.each([
    ["queued", "queued", true],
    ["settling", "settling", true],
    ["awaiting_approval", "awaiting_approval", true],
    ["completed", "settled", false],
    ["failed", "failed", false],
    ["cancelled", "cancelled", false],
    ["something_new", "pending", true],
  ])("should read a %s redemption as %s", (state, status, open) => {
    expect(redemptionStatus(state)).toBe(status);
    expect(isOpenStatus(redemptionStatus(state))).toBe(open);
  });

  it.each([
    ["reserving", "pending"],
    ["reserved", "pending"],
    ["settled", "settled"],
    ["failed", "failed"],
  ])("should read a %s subscription as %s", (state, status) => {
    expect(subscriptionStatus(state)).toBe(status);
  });
});

describe("statement pages", () => {
  const page = (id: number, next_cursor: string | null) => ({ id, next_cursor });
  const first = page(1, "a");
  const second = page(2, "b");
  const third = page(3, null);

  it("should keep the older pages in the order they were loaded", () => {
    const older = withPage(first, withPage(first, null, second), third);

    expect(loadedPages(first, older).map((page) => page.id)).toEqual([1, 2, 3]);
  });

  it("should drop the older pages once the first page is read again", () => {
    const older = withPage(first, null, second);

    expect(loadedPages({ ...first }, older).map((page) => page.id)).toEqual([1]);
  });
});
