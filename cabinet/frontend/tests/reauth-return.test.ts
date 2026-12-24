import { describe, expect, it } from "vitest";

import { isConfirmedReturn, reauthReturnPath, withoutReturnMark } from "@/views/admin/fees/model/reauth-draft";

const PAGE = "/cabinet/en/admin/fees";

describe("return from a sign-in confirmation", () => {
  it("should take only a marked page without an error for a confirmation", () => {
    const back = reauthReturnPath(PAGE, "");
    const search = back.slice(back.indexOf("?"));

    expect(isConfirmedReturn(search)).toBe(true);
    expect(isConfirmedReturn(`${search}&auth_error=not_confirmed`)).toBe(false);
    // Back and a plain visit reach the page without the mark.
    expect(isConfirmedReturn("")).toBe(false);
  });

  it("should not carry an earlier failure into the next confirmation", () => {
    expect(reauthReturnPath(PAGE, "?auth_error=not_confirmed&tab=a")).toBe(`${PAGE}?tab=a&reauth=1`);
  });

  it("should take the mark off the address and leave the rest", () => {
    expect(withoutReturnMark(PAGE, "?reauth=1")).toBe(PAGE);
    expect(withoutReturnMark(PAGE, "?tab=a&reauth=1")).toBe(`${PAGE}?tab=a`);
  });
});
