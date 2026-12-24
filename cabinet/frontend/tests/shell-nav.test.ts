import { describe, expect, it } from "vitest";

import { PERMISSION } from "@/shared/config/route-permissions";
import type { SessionUser } from "@/shared/contracts/admin";
import type { SessionState } from "@/shared/lib/session-state";
import { productGlyph } from "@/shared/ui/icons/products";
import { shellNav } from "@/views/shell/model/nav";

const t = (_key: string, fallback?: string) => fallback ?? "";

const user: SessionUser = { userId: "u1", email: "a@example.com", emailVerified: true, status: "active", role: "investor", isAdmin: false, roleIsBreakGlass: false };
const admin: SessionUser = { ...user, isAdmin: true };

const nav = (session: SessionState, allocations: Parameters<typeof shellNav>[2] = []) => shellNav(t, session, allocations);
const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id);
const hrefs = (items: readonly { href?: string }[]) => items.map(({ href }) => href);

const INVESTOR_TABS = ["portfolio", "invest", "statement", "wallet", "account"];
const ADMIN_TABS = ["portfolio", "invest", "wallet", "admin", "account"];
const ADMIN_SECTIONS = ["portfolio", "invest", "statement", "wallet", "admin", "account"];

describe("shellNav", () => {
  it.each<[string, SessionState]>([
    ["a guest", { status: "guest" }],
    ["a session not yet read", { status: "loading" }],
    ["an investor", { status: "active", user, permissions: [] }],
    ["a suspended admin", { status: "forbidden", user: { ...admin, status: "disabled" } }],
  ])("should offer no console to %s", (_who, session) => {
    const model = nav(session);

    expect(ids(model.sections)).toEqual(INVESTOR_TABS);
    expect(ids(model.screens)).toEqual(INVESTOR_TABS);
    expect(model.admin).toEqual([]);
  });

  it("should lead each tab to its screen with its go-to key", () => {
    const { screens } = nav({ status: "guest" });

    expect(screens.map(({ id, href, key }) => [id, href, key])).toEqual([
      ["portfolio", "/", "p"],
      ["invest", "/invest", "i"],
      ["statement", "/statement", "s"],
      ["wallet", "/wallet", "w"],
      ["account", "/account", "a"],
    ]);
  });

  it("should put one Admin tab before Account and list every console row for an admin", () => {
    const model = nav({ status: "active", user: admin, permissions: [PERMISSION.allocationManage] });

    expect(ids(model.sections)).toEqual(ADMIN_SECTIONS);
    expect(ids(model.tabs)).toEqual(ADMIN_TABS);
    expect(model.sections[4]).toMatchObject({ href: "/admin/allocations", label: "Admin", also: ["/admin"] });
    expect(ids(model.screens)).toEqual(INVESTOR_TABS);
    expect(model.admin.map(({ href, key }) => [href, key])).toEqual([
      ["/admin/allocations", "l"],
      ["/admin/valuation", "v"],
      ["/admin/fees", "f"],
      ["/admin/revenue", "r"],
      ["/admin/treasury", "t"],
    ]);
  });

  it("should lead a valuation-only seat to Valuation alone", () => {
    const model = nav({ status: "active", user: admin, permissions: [PERMISSION.valuationPost] });

    expect(hrefs(model.admin)).toEqual(["/admin/valuation"]);
    expect(ids(model.sections)).toEqual(ADMIN_SECTIONS);
    expect(model.sections[4]?.href).toBe("/admin/valuation");
  });

  it("should show no Admin tab to an admin seat that no console row admits", () => {
    const model = nav({ status: "active", user: admin, permissions: [] });

    expect(ids(model.sections)).toEqual(INVESTOR_TABS);
    expect(model.admin).toEqual([]);
  });

  it("should link every product by its encoded service slug, in the registry's order", () => {
    const { products } = nav({ status: "guest" }, [
      { service: "quy-nhon", title: "Quy Nhon", icon: "real_estate" },
      { service: "a b/c", title: "Odd", icon: "real_estate" },
    ]);

    expect(products.map(({ id, href, label }) => [id, href, label])).toEqual([
      ["product-quy-nhon", "/invest/quy-nhon", "Quy Nhon"],
      ["product-a b/c", "/invest/a%20b%2Fc", "Odd"],
    ]);
    expect(products[0]?.icon).toBe(productGlyph("real_estate"));
  });
});
