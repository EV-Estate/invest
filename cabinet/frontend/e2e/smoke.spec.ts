import { type BrowserContext, type Page, type Route, expect, test } from "@playwright/test";

const PAGES = ["/cabinet/en", "/cabinet/en/invest", "/cabinet/en/statement", "/cabinet/en/wallet", "/cabinet/en/account", "/cabinet/en/settings"];

/** Everything the browser reports as an error while the page runs. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`${message.text()} ${message.location().url}`);
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

// The wallet and account elements call evinvest.ltd when served from localhost. A test run
// must never reach prod, so every request that leaves the machine is answered here.
async function stubExternal(context: BrowserContext, seen: Set<string>): Promise<void> {
  await context.route(
    (url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1",
    async (route) => {
      const request = route.request();
      seen.add(`${request.method()} ${request.url()}`);
      await route.fulfill({
        status: 200,
        headers: {
          "access-control-allow-origin": (await request.headerValue("origin")) ?? "*",
          "access-control-allow-credentials": "true",
          "access-control-allow-headers": "content-type,x-ev-csrf",
        },
        contentType: "application/json",
        body: "{}",
      });
    },
  );
}

/** The two cookies the BFF sets for a session of `user`; those of `ENDED` have outlived theirs. */
const session = (user: string, baseURL: string | undefined) => [
  { name: "invest_session", value: user.repeat(43), url: baseURL ?? "" },
  { name: "invest_csrf", value: `csrf-${user}`, url: baseURL ?? "" },
];

const ENDED = "z";

for (const who of ["guest", "guest with an ended session", "signed-in"] as const) {
  test.describe(who, () => {
    const external = new Set<string>();
    test.afterAll(() => console.log(`${who}: stubbed external requests`, [...external]));
    test.beforeEach(async ({ context, baseURL }) => {
      await stubExternal(context, external);
      if (who !== "guest") await context.addCookies(session(who === "signed-in" ? "a" : ENDED, baseURL));
    });

    for (const path of PAGES) {
      test(`should open ${path} without console errors or horizontal scroll`, async ({ page }) => {
        const errors = collectErrors(page);

        const response = await page.goto(path);
        await page.waitForLoadState("networkidle");

        expect(response?.status()).toBe(200);
        await expect(page.getByRole("main")).toBeVisible();
        // The home page and the funds are the session's own: a wall for a guest, none for a session.
        if (path === "/cabinet/en" || path === "/cabinet/en/invest") {
          await expect(page.getByText("Sign in to see this")).toHaveCount(who === "signed-in" ? 0 : 1);
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, "horizontal overflow in px").toBeLessThanOrEqual(0);
        expect(errors).toEqual([]);
      });
    }
  });
}

test.describe("/login", () => {
  test.beforeEach(({ context }) => stubExternal(context, new Set()));

  test("should open the sign-in dialog for a guest whose ended session left its cookies", async ({ page, context, baseURL }) => {
    await context.addCookies(session(ENDED, baseURL));
    await page.goto("/cabinet/en/login");
    await expect(page.getByRole("link", { name: "Continue to sign in" })).toBeVisible();
    await expect(page).toHaveURL(/\/cabinet\/en\?login=$/);
  });

  test("should hold the keyboard in the dialog and give the focus back", async ({ page }) => {
    await page.goto("/cabinet/en/invest");
    const opener = page.getByRole("main").getByRole("button", { name: "Sign in" });
    await opener.press("Enter");

    const dialog = page.getByRole("dialog", { name: "Sign in" });
    const link = dialog.getByRole("link", { name: "Continue to sign in" });
    const close = dialog.getByRole("button", { name: "Close" });
    await expect(link).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(page).toHaveURL(/\/cabinet\/en\/invest$/);
  });

  test("should open the page to return to, and no dialog, for a live session", async ({ page, context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    // Drawn even for a moment, the dialog would be a flash at a signed-in reader.
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.body?.innerText.includes("Continue to sign in")) document.documentElement.dataset.dialogSeen = "";
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto("/cabinet/en/login?returnTo=/invest");
    await expect(page).toHaveURL(/\/cabinet\/en\/invest$/);
    await expect(page.getByRole("heading", { name: "Invest", exact: true })).toBeVisible();
    await expect(page.locator("html[data-dialog-seen]")).toHaveCount(0);
  });
});

test.describe("session", () => {
  test.beforeEach(({ context }) => stubExternal(context, new Set()));

  test("should end every tab's session when one signs out", async ({ context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    const [one, two] = [await context.newPage(), await context.newPage()];
    for (const tab of [one, two]) {
      await tab.goto("/cabinet/en");
      await expect(tab.getByRole("button", { name: "Account" })).toBeVisible();
    }

    await one.getByRole("button", { name: "Account" }).click();
    await one.getByRole("menuitem", { name: "Sign out" }).click();

    await expect(two.getByText("Sign in to see this")).toBeVisible();
    await expect(two.getByRole("button", { name: "Account" })).toHaveCount(0);
  });

  test("should show the new account in a tab of the previous one", async ({ context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    const [one, two] = [await context.newPage(), await context.newPage()];
    await one.goto("/cabinet/en");
    await expect(one.getByRole("button", { name: "Account" })).toBeVisible();

    await context.addCookies(session("b", baseURL));
    const reloaded = one.waitForEvent("load");
    await two.goto("/cabinet/en");

    await reloaded;
    await one.getByRole("button", { name: "Account" }).click();
    await expect(one.getByRole("menu").getByText("b@example.com")).toBeVisible();
    await expect(one.getByText("another account is signed in now: b@example.com")).toBeVisible();
  });

  test("should say that a sign-out failed, and finish it, evinvest.ltd's too, on the next page load", async ({ page, context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    await page.goto("/cabinet/en");
    await page.route("**/api/auth/logout", (route) => route.fulfill({ status: 500, body: "" }));

    await page.getByRole("button", { name: "Account" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();

    await expect(page.getByText("We couldn't sign you out. Please try again.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Account" })).toBeVisible();

    await page.unroute("**/api/auth/logout");
    const answers: number[] = [];
    page.on("response", (response) => {
      if (response.url().endsWith("/api/auth/logout")) answers.push(response.status());
    });
    const confirmPage = page.waitForURL((url) => url.hostname === "evinvest.ltd");
    // The page may leave for the confirm page before its own load is over.
    await page.reload({ waitUntil: "commit" });
    await confirmPage;
    expect(answers).toEqual([204]);

    await page.goto("/cabinet/en");
    await expect(page.getByText("Sign in to see this")).toBeVisible();
  });

  test("should give a session without a CSRF cookie a new one, and sign out with it", async ({ page, context, baseURL }) => {
    await context.addCookies(session("a", baseURL).filter(({ name }) => name === "invest_session"));
    await page.goto("/cabinet/en");
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("another account is signed in now")).toHaveCount(0);

    await page.getByRole("button", { name: "Account" }).click();
    const answered = page.waitForResponse("**/api/auth/logout");
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    expect((await answered).status()).toBe(204);
  });

  test("should mount the account page anew after a sign-out in another tab", async ({ context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    const [one, two] = [await context.newPage(), await context.newPage()];
    await one.goto("/cabinet/en");
    await two.goto("/cabinet/en/account");
    await expect(two.getByRole("button", { name: "Account" })).toBeVisible();
    const title = two.getByRole("main").getByRole("heading", { name: "Account" });
    await title.evaluate((node) => node.setAttribute("data-visitor", "a"));

    await one.getByRole("button", { name: "Account" }).click();
    await one.getByRole("menuitem", { name: "Sign out" }).click();

    await expect(two.getByRole("banner").getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(title).toBeVisible();
    await expect(two.locator("[data-visitor]")).toHaveCount(0);
  });

  test("should not start a login after a sign-in by the fallback link and a sign-out", async ({ page }) => {
    await page.goto("/cabinet/en/invest?login");
    await page.getByRole("link", { name: "Continue to sign in" }).click();
    await expect(page.getByRole("button", { name: "Account" })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("ev.cabinet.sign-in-return"))).toBeNull();
  });

  test("should finish an OAuth round trip on the page it started from", async ({ page }) => {
    await page.goto("/cabinet/en/invest");
    await page.getByRole("main").getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/login/);
    await expect(page.getByRole("link", { name: "Continue to sign in" })).toBeVisible();

    // Where concierge sends the browser once the provider is done.
    await page.goto("/cabinet");

    await expect(page).toHaveURL(/\/cabinet\/en\/invest$/);
    await expect(page.getByRole("button", { name: "Account" })).toBeVisible();
    await expect(page.getByText("Sign in to see this")).toHaveCount(0);
  });

  test("should say why an OAuth round trip failed on the page it started from", async ({ page }) => {
    await page.goto("/cabinet/en/invest?login");
    await expect(page.getByRole("link", { name: "Continue to sign in" })).toBeVisible();

    await page.goto("/cabinet?auth_error=denied");

    await expect(page).toHaveURL(/\/cabinet\/en\/invest\?auth_error=denied$/);
    await expect(page.getByText("Sign-in was cancelled, or this account is not active.")).toBeVisible();
  });

  test("should tell a signed-in reader why a confirmation failed, until they close it", async ({ page, context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    await page.goto("/cabinet/en/invest?auth_error=not_confirmed");
    const reason = page.getByText("You did not confirm your sign-in in time");
    await expect(reason).toBeVisible();
    await expect(page.getByRole("button", { name: "Account" })).toBeVisible();

    await page.getByRole("button", { name: "Close" }).click();

    await expect(reason).toHaveCount(0);
    await expect(page).toHaveURL(/\/cabinet\/en\/invest$/);
  });

  test("should not show a word it does not know", async ({ page }) => {
    await page.goto("/cabinet/api/auth/login?return_to=/cabinet/en/invest&auth_error=evil_word");
    await expect(page.getByText("Sign-in failed. Please try again.")).toBeVisible();
    await expect(page.getByText("evil_word")).toHaveCount(0);
  });

  test("should switch the account and come back to the same page", async ({ page, context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    await page.goto("/cabinet/en/invest");
    await page.getByRole("button", { name: "Account" }).click();
    const asked = page.waitForRequest((request) => request.url().includes("/api/auth/login"));
    await page.getByRole("menuitem", { name: "Switch account" }).click();

    expect(new URL((await asked).url()).search).toBe("?return_to=%2Fcabinet%2Fen%2Finvest&prompt=select_account");
    await expect(page).toHaveURL(/\/cabinet\/en\/invest$/);
    await page.getByRole("button", { name: "Account" }).click();
    await expect(page.getByText("b@example.com")).toBeVisible();
  });

  test("should not sign another account out from a page of the previous one", async ({ page, context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    await page.goto("/cabinet/en");
    await page.getByRole("button", { name: "Account" }).click();
    await expect(page.getByText("a@example.com")).toBeVisible();

    // Another tab signed "b" in, and this page has not heard of it.
    await context.addCookies(session("b", baseURL));
    await page.getByRole("menuitem", { name: "Sign out" }).click();

    await expect(page.getByText("another account is signed in now: b@example.com")).toBeVisible();
    await expect(page.getByRole("button", { name: "Account" })).toBeVisible();
  });
});

test.describe("money", () => {
  test.beforeEach(({ context }) => stubExternal(context, new Set()));

  const PRODUCT = "/cabinet/en/invest/quy-nhon";
  const POSITIONS = {
    positions: [{ service: "quy-nhon", units: "100", units_free: "35", units_in_orders: "90", nav: "10.25", value: "1281.25", cost_basis: "1250", pnl: "31.25", nav_as_of: "1790000000" }],
  };

  /** How many the stub has recorded: the figure a repeated request must not raise twice. */
  const recorded = async (page: Page, list: "subscriptions" | "redemptions"): Promise<number> => {
    const response = await page.request.get(`/cabinet/api/funds/${list}`);
    const body: Record<string, unknown[]> = await response.json();
    return body[list]?.length ?? 0;
  };

  /** The key of every request the page sends to `route`. */
  const sentKeys = (page: Page, route: "subscribe" | "redeem"): string[] => {
    const keys: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(`/api/funds/${route}`)) keys.push(request.postDataJSON().idempotency_key);
    });
    return keys;
  };

  /** The subscribe form filled, on its review step. */
  const openSubscribe = async (page: Page) => {
    await page.goto(PRODUCT);
    await page.getByRole("textbox").fill("100");
    await review(page);
  };

  const review = (page: Page) => page.getByRole("button", { name: "Review subscription" }).click();

  /** The stub acts on the next subscribe request, and the page never hears of it. */
  const loseNextAnswer = (page: Page, lose: (route: Route) => Promise<void>) =>
    page.route(
      "**/api/funds/subscribe",
      async (route) => {
        await route.fetch();
        await lose(route);
      },
      { times: 1 },
    );

  test("should create one subscription for a double click", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    const before = await recorded(page, "subscriptions");
    const keys = sentKeys(page, "subscribe");
    await openSubscribe(page);

    await page.getByRole("button", { name: "Invest 100.00 USDT" }).dblclick();

    await expect(page.getByText("Subscription pending")).toBeVisible();
    expect(keys).toHaveLength(1);
    expect(await recorded(page, "subscriptions")).toBe(before + 1);
  });

  test("should create one subscription when its answer is lost and the reader tries again", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    const before = await recorded(page, "subscriptions");
    const keys = sentKeys(page, "subscribe");
    await openSubscribe(page);
    await loseNextAnswer(page, (route) => route.fulfill({ status: 503, json: { error: "no answer", code: "unavailable" } }));

    await page.getByRole("button", { name: "Invest 100.00 USDT" }).click();
    await expect(page.getByText("We don't know yet if this went through")).toBeVisible();
    await page.getByRole("button", { name: "Try again" }).click();

    await expect(page.getByText("Subscription pending")).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect(await recorded(page, "subscriptions")).toBe(before + 1);
  });

  test("should create one subscription when its answer is lost and the page is reloaded", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    const before = await recorded(page, "subscriptions");
    const keys = sentKeys(page, "subscribe");
    await openSubscribe(page);
    await loseNextAnswer(page, (route) => route.abort());
    await page.getByRole("button", { name: "Invest 100.00 USDT" }).click();
    await expect(page.getByText("We don't know yet if this went through")).toBeVisible();

    await page.reload();
    await expect(page.getByText("Your earlier request may have gone through")).toBeVisible();
    await expect(page.getByText("You asked to invest 100.00 USDT.")).toBeVisible();
    await page.getByRole("button", { name: "Check and try again" }).click();

    await expect(page.getByText("Subscription pending")).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect(await recorded(page, "subscriptions")).toBe(before + 1);

    await page.reload();
    await expect(page.getByRole("textbox")).toBeVisible();
    await expect(page.getByText("Your earlier request may have gone through")).toHaveCount(0);
  });

  test("should ask to confirm again when the price changed before the retry", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    const before = await recorded(page, "subscriptions");
    const keys = sentKeys(page, "subscribe");
    await openSubscribe(page);
    await page.route("**/api/funds/subscribe", (route) => route.abort(), { times: 1 });
    await page.getByRole("button", { name: "Invest 100.00 USDT" }).click();
    await expect(page.getByText("We don't know yet if this went through")).toBeVisible();

    await page.reload();
    await page.route("**/api/funds/subscribe", (route) => route.fulfill({ status: 400, json: { error: "price moved", code: "stale_nav" } }), { times: 1 });
    await page.route("**/api/funds/nav?*", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), nav: "12.5" } });
    });
    await page.getByRole("button", { name: "Check and try again" }).click();

    await expect(page.getByText("The price changed or is more than 24 hours old")).toBeVisible();
    await expect(page.getByRole("button", { name: "try again" })).toHaveCount(0);
    await expect(page.getByText("Buys 8.00 units at 12.50 USDT per unit.")).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(await recorded(page, "subscriptions")).toBe(before);

    await review(page);
    await page.getByRole("button", { name: "Invest 100.00 USDT" }).click();
    await expect(page.getByText("Subscription pending")).toBeVisible();
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(await recorded(page, "subscriptions")).toBe(before + 1);
  });

  test("should redeem no more than the free units, once for a double click", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    const before = await recorded(page, "redemptions");
    const keys = sentKeys(page, "redeem");
    await page.goto(PRODUCT);
    await page.getByRole("tab", { name: "Redeem" }).click();
    const units = page.getByRole("textbox");
    const submit = page.getByRole("button", { name: "Review redemption" });

    // 100 are in the holding account and 125 are owned; 35 are free.
    await units.fill("36");
    await expect(page.getByText("35.00 units are free to redeem.")).toBeVisible();
    await expect(submit).toBeDisabled();
    await page.getByRole("button", { name: "Max" }).click();
    await expect(units).toHaveValue("35");
    await submit.click();
    await page.getByRole("button", { name: "Redeem", exact: true }).dblclick();

    await expect(page.getByText("Redemption queued")).toBeVisible();
    expect(keys).toHaveLength(1);
    expect(await recorded(page, "redemptions")).toBe(before + 1);
  });

  test("should not offer a redemption while the positions did not load", async ({ page, context, baseURL }) => {
    await context.addCookies(session("d", baseURL));
    await page.goto(PRODUCT);
    const main = page.getByRole("main");
    const retry = main.getByRole("button", { name: "Try again" }).first();

    await expect(retry).toBeVisible();
    await expect(main.getByText("You hold no units")).toHaveCount(0);
    await expect(main.getByRole("button", { name: "Review redemption" })).toHaveCount(0);

    await page.route("**/api/funds/positions", (route) => route.fulfill({ json: POSITIONS }));
    await retry.click();

    await main.getByRole("tab", { name: "Redeem" }).click();
    await expect(main.getByText("35.00 units are free to redeem.")).toBeVisible();
  });

  test("should say that the positions did not load, and show them after a retry", async ({ page, context, baseURL }) => {
    await context.addCookies(session("d", baseURL));
    await page.goto("/cabinet/en");
    const main = page.getByRole("main");
    const retry = main.getByRole("button", { name: "Try again" }).first();

    await expect(retry).toBeVisible();
    await expect(main.getByText("$0.00")).toHaveCount(0);
    await expect(main.getByText("Nothing invested yet")).toHaveCount(0);
    await expect(main.getByText("0 strategies")).toHaveCount(0);

    await page.route("**/api/funds/positions", (route) => route.fulfill({ json: POSITIONS }));
    await retry.click();

    await expect(main.getByText("1,281.25 USDT").first()).toBeVisible();
    await expect(retry).toHaveCount(0);
  });

  /** What an earlier page of this user left behind, without the answer. */
  const leaveIntent = (page: Page, user: string, operation: "subscribe" | "redeem", amount: string) =>
    page.addInitScript(
      ([userId, operation, amount]) => {
        const key = `ev.cabinet.intent:${userId}:${operation}:quy-nhon`;
        if (sessionStorage.getItem("left") !== null) return;
        sessionStorage.setItem("left", "1");
        localStorage.setItem(key, JSON.stringify({ key: crypto.randomUUID(), operation, service: "quy-nhon", amount, userId, createdAt: Date.now() }));
      },
      [`00000000-0000-4000-8000-00000000000${user}`, operation, amount] as const,
    );

  const earlier = "Your earlier request may have gone through";

  for (const [operation, asked, receipt] of [
    ["subscribe", "You asked to invest 100.00 USDT.", "Subscription pending"],
    ["redeem", "You asked to redeem 5.00 units.", "Redemption queued"],
  ] as const) {
    test(`should show and settle an earlier ${operation} request while dealing is paused`, async ({ page, context, baseURL }) => {
      await context.addCookies(session("f", baseURL));
      await leaveIntent(page, "f", operation, operation === "subscribe" ? "100" : "5");
      await page.goto(PRODUCT);

      await expect(page.getByText(earlier)).toBeVisible();
      await expect(page.getByText(asked)).toBeVisible();
      await expect(page.getByRole("button", { name: "Review subscription" })).toBeDisabled();
      await page.getByRole("button", { name: "Check and try again" }).click();

      await expect(page.getByText(receipt)).toBeVisible();
      await expect(page.getByText(earlier)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Review subscription" })).toBeDisabled();
    });
  }

  for (const [code, nav, refusal, blocked] of [
    ["stale_nav", { stale: true }, "The price changed or is more than 24 hours old", "dealing is paused until a fresh one is posted"],
    ["capacity_exceeded", { remaining_capacity: "0" }, "Subscription failed", "issued its full authorised supply"],
  ] as const) {
    test(`should say why an earlier request was refused with ${code}, and block the next one`, async ({ page, context, baseURL }) => {
      await context.addCookies(session("c", baseURL));
      await leaveIntent(page, "c", "subscribe", "100");
      await page.goto(PRODUCT);
      await page.route("**/api/funds/subscribe", (route) => route.fulfill({ status: 400, json: { error: "refused", code } }));
      await page.route("**/api/funds/nav?*", async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), ...nav } });
      });
      await page.getByRole("button", { name: "Check and try again" }).click();

      await expect(page.getByText(blocked)).toBeVisible();
      await expect(page.getByText(refusal)).toBeVisible();
      await expect(page.getByRole("button", { name: "Review subscription" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Check and try again" })).toHaveCount(0);
    });
  }

  test("should show a second tab what the first one asked, until it has the answer", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    const second = await context.newPage();
    await second.goto(PRODUCT);
    await expect(second.getByRole("textbox")).toBeEnabled();
    await openSubscribe(page);
    await loseNextAnswer(page, (route) => route.abort());
    await page.getByRole("button", { name: "Invest 100.00 USDT" }).click();

    await expect(second.getByText(earlier)).toBeVisible();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("Subscription pending")).toBeVisible();
    await expect(second.getByText(earlier)).toHaveCount(0);
  });

  test("should fit a very long amount on a phone", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(PRODUCT);
    await page.getByRole("textbox").fill("123456789012345678.123456789012345678");
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    // The longest the fund still has room for, to the last digit, on the review step.
    await page.getByRole("textbox").fill("1234567.123456789012345678");
    await review(page);
    await expect(page.getByRole("button", { name: "Invest 1,234,567.123456789012345678 USDT" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test("should open the redeem form without a markup error", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    const errors = collectErrors(page);
    await page.goto(PRODUCT);
    await page.getByRole("tab", { name: "Redeem" }).click();
    await expect(page.getByRole("textbox")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("should hydrate the funds when the NAV and the redemptions did not load", async ({ page, context, baseURL }) => {
    await context.addCookies(session("e", baseURL));
    const errors = collectErrors(page);
    await page.goto("/cabinet/en/invest");
    await expect(page.getByRole("button", { name: "Try again" }).first()).toBeVisible();
    // The browser reports the 503 answers themselves too.
    expect(errors.filter((text) => !text.includes("status of 503"))).toEqual([]);
  });
});

// The field shows its chord once the palette's key is bound; a press before that is lost.
const keysBound = (page: Page) => expect(page.getByRole("button", { name: /Search everything (⌘|Ctrl)/ })).toBeVisible();

const horizontalOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const ADMIN = "1";
const SUSPENDED = "2";

test.describe("shell on a desktop", () => {
  test.beforeEach(async ({ context }, { project }) => {
    test.skip(project.name !== "desktop-1440", "the sections are in the top bar from md up");
    await stubExternal(context, new Set());
  });

  test("should mark the section the reader is on as the current page", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    await page.goto("/cabinet/en");
    const sections = page.getByRole("banner").getByRole("navigation", { name: "Primary" });
    const portfolio = sections.getByRole("link", { name: "Portfolio" });
    const wallet = sections.getByRole("link", { name: "Wallet" });
    await expect(portfolio).toHaveAttribute("aria-current", "page");

    await wallet.click();

    await expect(page).toHaveURL(/\/cabinet\/en\/wallet$/);
    await expect(wallet).toHaveAttribute("aria-current", "page");
    await expect(portfolio).not.toHaveAttribute("aria-current");
  });

  test("should open the search palette from the keyboard and go to the chosen screen", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    await page.goto("/cabinet/en");
    await keysBound(page);

    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Search" });
    await expect(palette).toBeVisible();
    await page.keyboard.type("Wallet");
    await expect(palette.getByRole("option", { name: /Wallet/ })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");

    await expect(page).toHaveURL(/\/cabinet\/en\/wallet$/);
    await expect(palette).toHaveCount(0);
  });

  test("should give an admin the search and the go-to keys right after a full page load", async ({ page, context, baseURL }) => {
    await context.addCookies(session(ADMIN, baseURL));
    const errors = collectErrors(page);
    await page.goto("/cabinet/en");
    await expect(page.getByRole("banner").getByRole("link", { name: "Admin" })).toBeVisible();
    await keysBound(page);

    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Search" });
    await expect(palette.getByRole("option", { name: /Valuation & redemptions/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    for (const key of ["z", "g", "v"]) await page.keyboard.press(key);

    await expect(page).toHaveURL(/\/cabinet\/en\/admin\/valuation$/);
    await expect(page.getByRole("main").getByRole("heading", { name: "Valuation & redemptions" }).first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("should put the skip link first and move the focus to the page", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    await page.goto("/cabinet/en");
    await expect(page.getByRole("button", { name: "Account" })).toBeVisible();

    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press("Enter");

    await expect(page.getByRole("main")).toBeFocused();
  });
});

test.describe("shell on a phone", () => {
  test.beforeEach(async ({ context }, { project }) => {
    test.skip(project.name !== "phone-390", "the tab bar is below md");
    await stubExternal(context, new Set());
  });

  test("should navigate by the bottom bar and mark the current page", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    await page.goto("/cabinet/en");
    const tabs = page.getByRole("navigation", { name: "Primary" });
    await expect(tabs.getByRole("link", { name: "Portfolio" })).toHaveAttribute("aria-current", "page");

    await tabs.getByRole("link", { name: "Wallet" }).tap();

    await expect(page).toHaveURL(/\/cabinet\/en\/wallet$/);
    await expect(tabs.getByRole("link", { name: "Wallet" })).toHaveAttribute("aria-current", "page");
  });

  test("should open the account menu from the top bar and sign out", async ({ page, context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    await page.goto("/cabinet/en");

    await page.getByRole("banner").getByRole("button", { name: "Account" }).tap();
    await expect(page.getByRole("menu").getByText("a@example.com")).toBeVisible();
    const answered = page.waitForResponse("**/api/auth/logout");
    const confirmPage = page.waitForURL((url) => url.hostname === "evinvest.ltd");
    await page.getByRole("menuitem", { name: "Sign out" }).tap();

    expect((await answered).status()).toBe(204);
    await confirmPage;
  });

  for (const locale of ["en", "ru", "de"]) {
    test(`should not scroll sideways for an admin in ${locale}`, async ({ page, context, baseURL }) => {
      await context.addCookies(session(ADMIN, baseURL));
      await page.goto(`/cabinet/${locale}/admin/valuation`);
      await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
      await page.waitForLoadState("networkidle");

      expect(await horizontalOverflow(page), "horizontal overflow in px").toBeLessThanOrEqual(0);
    });
  }
});

test.describe("access screens", () => {
  test.beforeEach(({ context }) => stubExternal(context, new Set()));

  const wall = "Sign in to see this";
  const forbidden = "You don't have the credentials to view this page.";
  const unavailable = "Sign-in is unavailable right now";

  test("should put the sign-in wall up when the session ends under an open page", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    await page.goto("/cabinet/en/wallet");
    await expect(page.getByRole("button", { name: "Account" })).toBeVisible();

    await context.addCookies(session(ENDED, baseURL));
    await page.goto("/cabinet/en/invest");

    await expect(page.getByRole("main").getByText(wall)).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
  });

  test("should replace the frame with a 403 for a suspended seat and keep its way out", async ({ page, context, baseURL }) => {
    await context.addCookies(session(SUSPENDED, baseURL));
    await page.goto("/cabinet/en");

    await expect(page.getByRole("main").getByText(forbidden)).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
    await page.getByRole("button", { name: "Account" }).click();
    await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
  });

  test("should show a 403 to an investor on a console page", async ({ page, context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    await page.goto("/cabinet/en/admin/fees");

    await expect(page.getByRole("main").getByText(forbidden)).toBeVisible();
  });

  test("should offer a retry while the BFF cannot say, and recover", async ({ page, context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    await page.route("**/api/auth/session", (route) => route.fulfill({ status: 503, json: { error: "unavailable", code: "unavailable" } }));
    await page.goto("/cabinet/en");
    await expect(page.getByRole("main").getByText(unavailable)).toBeVisible();
    await expect(page.getByText(wall)).toHaveCount(0);

    await page.unroute("**/api/auth/session");
    await page.getByRole("button", { name: "Try again" }).click();

    await expect(page.getByRole("button", { name: "Account" })).toBeVisible();
    await expect(page.getByText(unavailable)).toHaveCount(0);
  });
});

test.describe("statement and property", () => {
  test.beforeEach(({ context }) => stubExternal(context, new Set()));

  test("should page the statement by its cursor", async ({ page, context, baseURL }) => {
    await context.addCookies(session("a", baseURL));
    const fee = (id: string) => ({ id, service: "quy-nhon", trigger: "period", nav: "10", management: "1", performance: "0", debt_opening: "0", charged_units: "0.1", charged_cash: id, debt_carried: "0", high_water_mark: "10", assessed_at: "1790000000" });
    await page.route("**/api/funds/fees?*", (route) => {
      const first = new URL(route.request().url()).searchParams.get("cursor") === null;
      return route.fulfill({ json: { assessments: [fee(first ? "1" : "2")], next_cursor: first ? "more" : null } });
    });
    await page.goto("/cabinet/en/statement");
    const main = page.getByRole("main");
    await main.getByRole("button", { name: "Fees" }).click();
    await expect(main.getByText("1.00 USDT").filter({ visible: true })).toBeVisible();

    await main.getByRole("button", { name: "Load more" }).click();

    // The button is gone with the last page: the focus goes to the first row it brought.
    await expect(page.locator(":focus")).toContainText("2.00 USDT");
    await expect(main.getByText("2.00 USDT").filter({ visible: true })).toBeVisible();
    await expect(main.getByText("1.00 USDT").filter({ visible: true })).toBeVisible();
    await expect(main.getByRole("button", { name: "Load more" })).toHaveCount(0);
  });

  test("should show the property behind a holding as a share through the fund", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    await page.goto("/cabinet/en/invest/quy-nhon");

    await expect(page.getByRole("heading", { name: "Property behind your units" })).toBeVisible();
    await expect(page.getByText("An indirect share through the fund.")).toBeVisible();
    const link = page.getByRole("link", { name: /TMS Luxury Hotel/ });
    await expect(link).toHaveAttribute("href", "https://estate.evinvest.ltd/buildings/tms");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener");
  });

  test("should drop the property once a re-read after a deal fails", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    await page.goto("/cabinet/en/invest/quy-nhon");
    await expect(page.getByRole("heading", { name: "Property behind your units" })).toBeVisible();
    await page.route("**/api/funds/property-exposure?*", (route) => route.fulfill({ status: 503, json: { error: "analytics is down", code: "unavailable" } }));
    const asked = page.waitForResponse("**/api/funds/property-exposure?*");

    await subscribeHundred(page);
    await asked;

    await expect(page.getByText("Property behind your units")).toHaveCount(0);
  });

  test("should hide the property and keep the position when analytics is down", async ({ page, context, baseURL }) => {
    await context.addCookies(session("c", baseURL));
    await page.route("**/api/funds/property-exposure?*", (route) => route.fulfill({ status: 503, json: { error: "analytics is down", code: "unavailable" } }));
    const asked = page.waitForResponse("**/api/funds/property-exposure?*");
    await page.goto("/cabinet/en/invest/quy-nhon");
    await asked;

    await expect(page.getByText("Your units").first()).toBeVisible();
    await expect(page.getByText("Property behind your units")).toHaveCount(0);
  });
});

const HOLDER = "c";
const HELD_PRODUCT = "/cabinet/en/invest/quy-nhon";

/** A subscription of 100 USDT, sent. */
async function subscribeHundred(page: Page) {
  await page.getByRole("textbox").fill("100");
  await page.getByRole("button", { name: "Review subscription" }).click();
  await page.getByRole("button", { name: "Invest 100.00 USDT" }).click();
}

test.describe("keyboard", () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await stubExternal(context, new Set());
    await context.addCookies(session(HOLDER, baseURL));
  });

  test("should move between the order tabs with the arrows and leave them with Tab", async ({ page }) => {
    await page.goto(HELD_PRODUCT);
    const subscribe = page.getByRole("tab", { name: "Subscribe" });
    const redeem = page.getByRole("tab", { name: "Redeem" });
    await subscribe.focus();

    await page.keyboard.press("ArrowRight");

    await expect(redeem).toBeFocused();
    await expect(redeem).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("tabpanel").locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Shift+Tab");
    await expect(redeem).toBeFocused();
    await page.keyboard.press("Home");
    await expect(subscribe).toBeFocused();
    await expect(subscribe).toHaveAttribute("aria-selected", "true");
  });

  test("should move between the trade terminal's order tabs with the arrows", async ({ page }) => {
    await page.goto(`${HELD_PRODUCT}/trade`);
    const open = page.getByRole("tab", { name: "Open orders" });
    await open.focus();

    await page.keyboard.press("ArrowRight");

    const history = page.getByRole("tab", { name: "Order history" });
    await expect(history).toBeFocused();
    await expect(history).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(page.getByRole("tab", { name: "Fills" })).toBeFocused();
    await expect(page.getByRole("tab", { name: "Fills" })).toHaveAttribute("aria-selected", "true");
  });

  test("should pick a statement list from the keyboard", async ({ page }) => {
    await page.goto("/cabinet/en/statement");
    const main = page.getByRole("main");
    await main.getByRole("button", { name: "Subscriptions" }).focus();

    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");

    await expect(main.getByRole("button", { name: "Redemptions" })).toBeFocused();
    await expect(main.getByRole("button", { name: "Redemptions" })).toHaveAttribute("aria-pressed", "true");
  });

  test("should keep the focus through the review step and the receipt", async ({ page }) => {
    await page.goto(HELD_PRODUCT);
    await page.getByRole("textbox").fill("100");
    await page.getByRole("button", { name: "Review subscription" }).click();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("button", { name: "Review subscription" })).toBeFocused();

    await page.getByRole("button", { name: "Review subscription" }).click();
    await page.getByRole("button", { name: "Invest 100.00 USDT" }).click();

    await expect(page.getByRole("heading", { name: "Subscription pending" })).toBeFocused();
    await expect(page.getByText("1.00 unit at 10.25 USDT NAV is minted")).toBeVisible();
  });

  test("should return the focus to the redeem form after Back", async ({ page }) => {
    await page.goto(HELD_PRODUCT);
    await page.getByRole("tab", { name: "Redeem" }).click();
    await page.getByRole("textbox").fill("5");
    await page.getByRole("button", { name: "Review redemption" }).click();

    await page.getByRole("button", { name: "Back" }).click();

    await expect(page.getByRole("button", { name: "Review redemption" })).toBeFocused();
  });

  test("should announce a cancelled redemption and keep the focus on the outcome", async ({ page }) => {
    await page.goto(HELD_PRODUCT);
    await page.getByRole("tab", { name: "Redeem" }).click();
    await page.getByRole("textbox").fill("5");
    await page.getByRole("button", { name: "Review redemption" }).click();
    await page.getByRole("button", { name: "Redeem", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Redemption queued" })).toBeFocused();

    // The stub's records are shared with the tests that run beside this one, so rows are not counted.
    await page.getByRole("button", { name: "Cancel", exact: true }).last().click();

    await expect(page.getByRole("status").filter({ hasText: "Redemption cancelled." })).toBeFocused();
  });
});

test.describe("failed reads and long text", () => {
  test.beforeEach(({ context }) => stubExternal(context, new Set()));

  test("should say that the fund names did not load", async ({ page, context, baseURL }) => {
    await context.addCookies(session("3", baseURL));
    await page.goto("/cabinet/en");

    await expect(page.getByRole("main").getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("should wrap a long unbroken reason of a pending fee change", async ({ page, context, baseURL }) => {
    await context.addCookies(session("1", baseURL));
    const terms = { management_bps: 200, performance_bps: 2000, hurdle_bps: 0, basis: "nav", crystallization: "monthly" };
    const reason = `https://example.com/${"a".repeat(160)}`;
    const change = { ...terms, id: "c1", service: "quy-nhon", version: 1, state: "scheduled", effective_from: "1800000000", requirement: "admin", consilium_id: null, approval_state: null, approval_holders: null, approval_executable_at: null, requested_by: "u", requested_at: "1790000000", scheduled_at: "1790000000", applied_at: "0", reason, notices_waived_by: null, notices_waived_by_email: null, notices_waived_at: "0", notices_waived_users: [], undelivered_notices: 0, notices_given_up: 0, notices_unacknowledged: 0 };
    const allocation = { service: "quy-nhon", title: "Quy Nhon", summary: "A house by the sea.", icon: "real_estate", state: "open", access: "invest", caller_access: "invest", backing: "cash", unit_cap: "1000000", created_at: "1760000000", updated_at: "1760000000" };
    const answers: Record<string, unknown> = {
      "**/api/admin/allocations": { allocations: [allocation] },
      "**/api/admin/fees/policies": { policies: [{ service: "quy-nhon", configured: false, ...terms, updated_at: "0", version: 0, effective_from: "0", pending: change }] },
      "**/api/admin/fees/changes*": { changes: [] },
      "**/api/admin/fees/assessments*": { assessments: [], next_cursor: null },
      "**/api/admin/fees/shares*": { service: "quy-nhon", units: "0", value: "0" },
    };
    for (const [url, json] of Object.entries(answers)) await page.route(url, (route) => route.fulfill({ json }));
    await page.goto("/cabinet/en/admin/fees");

    await expect(page.getByText(reason)).toBeVisible();

    expect(await horizontalOverflow(page), "horizontal overflow in px").toBeLessThanOrEqual(0);
  });
});
