import { describe, expect, it } from "vitest";

import { approvalStateTone } from "../views/admin/fees/lib/approval";
import { changeStateTone } from "../views/admin/fees/lib/format";

describe("approvalStateTone", () => {
  it.each([
    ["executed", "positive"],
    [null, "primary"],
    ["open", "primary"],
    ["passed", "primary"],
    ["rejected", "error"],
    ["vetoed", "error"],
    ["execution_failed", "error"],
    ["expired", "neutral"],
    ["cancelled", "neutral"],
    ["void", "neutral"],
    ["some_future_state", "neutral"],
  ])("should give the approval state %s the tone %s", (state, tone) => {
    expect(approvalStateTone(state)).toBe(tone);
  });
});

describe("changeStateTone", () => {
  it.each([
    ["active", "positive"],
    ["scheduled", "primary"],
    ["awaiting_consilium", "primary"],
    ["rejected", "error"],
    ["superseded", "neutral"],
    ["cancelled", "neutral"],
    ["some_future_state", "neutral"],
    [undefined, "neutral"],
  ])("should give the change state %s the tone %s", (state, tone) => {
    expect(changeStateTone(state)).toBe(tone);
  });
});
