import { describe, expect, it } from "vitest";

import { decideSession } from "../shared/lib/session-gate";

const login = (returnTo: string | null, locale: string | null = "ru") =>
  decideSession({
    pathname: `/${locale ?? "en"}/login`,
    search: returnTo === null ? "" : `?${new URLSearchParams({ returnTo })}`,
    locale,
  });

describe("decideSession", () => {
  it.each(["/", "/ru", "/ru/invest", "/ru/admin/fees", "/ru/loginx"])("should render %s for a guest", (pathname) => {
    expect(decideSession({ pathname, search: "", locale: "ru" })).toBeNull();
  });

  it("should open the sign-in dialog over the home page on /login", () => {
    expect(login(null)).toEqual({ pathname: "/ru", search: "?login=" });
  });

  it("should fall back to English when the request names no locale", () => {
    expect(decideSession({ pathname: "/login", search: "", locale: null })).toEqual({ pathname: "/en", search: "?login=" });
  });

  it.each(["/invest?tab=book", "/ru/invest?tab=book", "/cabinet/de/invest?tab=book"])(
    "should return to %s in the request's locale with its query",
    (returnTo) => {
      expect(login(returnTo)).toEqual({ pathname: "/ru/invest", search: "?tab=book&login=" });
    },
  );

  it.each(["https://evil.test/x", "//evil.test/x", "/\\evil.test", "invest", "", "/login", "/ru/login?returnTo=/invest"])(
    "should ignore the return target %j and go home",
    (returnTo) => {
      expect(login(returnTo)).toEqual({ pathname: "/ru", search: "?login=" });
    },
  );

  it.each(["/..//evil.test", "/\t/evil.test/x"])("should keep the redirect for %j inside the zone", (returnTo) => {
    expect(login(returnTo)?.pathname).toMatch(/^\/ru(\/|$)/);
  });
});
