import { describe, expect, it } from "vitest";

import type { Redemption } from "@/shared/contracts";
import { shownRedemptions } from "@/views/invest/lib/own-requests";

const redemption = (id: number, state: string): Redemption => ({ id: String(id), service: "quy-nhon", units: 1n as Redemption["units"], nav: null, cash: null, state, failure_reason: "" });
const ids = (list: Redemption[]) => list.map((r) => r.id);

describe("the requests shown on a product", () => {
  it("should show every redemption that can still be cancelled, however old", () => {
    const list = [1, 2, 3, 4, 5, 6, 7].map((id) => redemption(id, id === 7 ? "queued" : "completed"));

    expect(ids(shownRedemptions(list))).toEqual(["1", "2", "3", "4", "7"]);
  });

  it("should show more than the usual count when that many are queued", () => {
    const list = [1, 2, 3, 4, 5, 6].map((id) => redemption(id, "queued"));

    expect(shownRedemptions(list)).toHaveLength(6);
  });

  it("should show the newest when nothing can be cancelled", () => {
    const list = [1, 2, 3, 4, 5, 6].map((id) => redemption(id, "completed"));

    expect(ids(shownRedemptions(list))).toEqual(["1", "2", "3", "4", "5"]);
  });
});
