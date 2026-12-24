import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetReturnPage, rememberReturnPage, returnPageOf, safeReturnPage, takeReturnPage } from "@/features/auth/model/return-page";

describe("safeReturnPage", () => {
  it.each(["/cabinet", "/cabinet/en", "/cabinet/ru/invest?tab=book", "/cabinet?x=1"])("should keep %s", (page) => {
    expect(safeReturnPage(page)).toBe(page);
  });

  it.each([
    null,
    "",
    "/",
    "/cabinetx",
    "cabinet",
    "https://evil.test/cabinet",
    "//evil.test/cabinet",
    "/cabinet//evil.test",
    "/cabinet/\\evil.test",
    "/cabinet/../admin",
    "/cabinet/%2E%2e/x",
    "/cabinet/%2fevil.test",
    "/cabinet/%5cevil.test",
    "/cabinet/a b",
    "/cabinet/a\nb",
    "/cabinet/api/auth/logout",
    "/cabinet/auth/callback",
    "/cabinet/en/login",
    `/cabinet/${"a".repeat(2048)}`,
  ])("should drop %j", (page) => {
    expect(safeReturnPage(page)).toBeNull();
  });
});

describe("returnPageOf", () => {
  it("should be the page without the dialog", () => {
    expect(returnPageOf("/en/invest", new URLSearchParams("tab=book&login=&auth_error=denied"))).toBe("/cabinet/en/invest?tab=book");
  });

  it("should fall back to the root for a page that cannot be returned to", () => {
    expect(returnPageOf("/en/invest", new URLSearchParams({ next: "//evil.test" }))).toBe("/cabinet");
  });
});

describe("the page kept across a sign-in", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("should be given back once", () => {
    rememberReturnPage("/cabinet/en/invest");
    expect(takeReturnPage()).toBe("/cabinet/en/invest");
    expect(takeReturnPage()).toBeNull();
  });

  it("should be gone after the dialog closes or ten minutes pass", () => {
    rememberReturnPage("/cabinet/en/invest");
    forgetReturnPage();
    expect(takeReturnPage()).toBeNull();
    rememberReturnPage("/cabinet/en/invest", 0);
    expect(takeReturnPage(10 * 60_000)).toBeNull();
  });

  it.each(["not json", "null", "{}", '{"page":"//evil.test","at":0}', '{"page":"/cabinet/en"}'])("should ignore a stored %s", (raw) => {
    store.set("ev.cabinet.sign-in-return", raw);
    expect(takeReturnPage(1)).toBeNull();
    expect(store.size).toBe(0);
  });
});
