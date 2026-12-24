import { describe, expect, it } from "vitest";

import { RequestError } from "@/shared/lib/api-client";
import { feeRefusal } from "@/views/admin/fees/lib/refusals";

const english = (_key: string, text: string) => text;
const refused = (code: "account_pending" | "not_enough_owners" | "failed_precondition") => new RequestError("the BFF's own sentence", 412, null, {}, code);

describe("a refused fee change", () => {
  it("should say that too few owners are left to decide", () => {
    expect(feeRefusal(refused("not_enough_owners"), { kind: "schedule" }, english)).toContain("too few active owners");
  });
  it("should say that the requester's account has not arrived yet", () => {
    expect(feeRefusal(refused("account_pending"), { kind: "schedule" }, english)).toContain("Try again in a few minutes");
  });
  it("should leave a general refusal to the BFF's sentence", () => {
    expect(feeRefusal(refused("failed_precondition"), { kind: "schedule" }, english)).toBeNull();
  });
});
