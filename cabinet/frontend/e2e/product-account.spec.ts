import { type BrowserContext, type Page, expect, test } from "@playwright/test";

// The account that pays for a product, and invest's notification settings, against
// `stub-bff.mjs`: the cookies `stub_account` and `stub_notify` say what banking and concierge
// answer. The phone project runs all of it at 390 px.

const PRODUCT = "/cabinet/en/invest/quy-nhon";
const SA_PRODUCT = "/cabinet/en/invest/service_arb";
const SETTINGS = "/cabinet/en/settings";
const GRANT_PAGE = "https://evinvest.ltd/wallet/mandate?request=r-1";

/** Nothing leaves the machine: evinvest.ltd is answered here. */
const stubExternal = (context: BrowserContext) =>
  context.route(
    (url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1",
    async (route) =>
      route.fulfill({
        status: 200,
        headers: { "access-control-allow-origin": (await route.request().headerValue("origin")) ?? "*", "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type,x-ev-csrf" },
        contentType: "application/json",
        body: "{}",
      }),
  );

const cookies = (context: BrowserContext, baseURL: string | undefined, values: Record<string, string>) =>
  context.addCookies(Object.entries(values).map(([name, value]) => ({ name, value, url: baseURL ?? "" })));

/** A holder of units ("c"), with what the stub is to answer for them. */
const signIn = (context: BrowserContext, baseURL: string | undefined, values: Record<string, string> = {}) =>
  cookies(context, baseURL, { invest_session: "c".repeat(43), invest_csrf: "csrf-c", ...values });

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The URL of every request with `method` to a path that ends in `path`. */
function sent(page: Page, method: string, path: string): string[] {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (request.method() === method && new URL(request.url()).pathname.endsWith(path)) urls.push(request.url());
  });
  return urls;
}

/** What the browser reports as an error, without its own line for a refused request. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

test.beforeEach(({ context }) => stubExternal(context));

test.describe("the account that pays for a product", () => {
  const main = (page: Page) => page.getByRole("main");
  const panelTitle = (page: Page) => page.getByRole("heading", { name: "Account for this product" });
  const grant = (page: Page) => page.getByRole("button", { name: "Grant permission" });
  const transfer = (page: Page) => page.getByRole("button", { name: "Transfer from your main account" });
  const available = (page: Page) => main(page).getByText("Available", { exact: true });
  const zero = (page: Page) => main(page).getByText("0.00 USDT", { exact: true });

  /** The amount typed, reviewed and confirmed. */
  const buy = async (page: Page, amount: string) => {
    await page.getByRole("textbox").fill(amount);
    await page.getByRole("button", { name: "Review subscription" }).click();
    await page.getByRole("button", { name: `Invest ${amount}.00 USDT` }).click();
  };
  const refusal = (page: Page) => page.getByRole("alert").filter({ hasText: "Subscription failed" });

  test("should ask for the permission, open the grant page in this tab, and show the balance once granted", async ({ page, context, baseURL }) => {
    await signIn(context, baseURL, { stub_account: "required" });
    const errors = collectErrors(page);
    const asked = sent(page, "POST", "/api/account/mandate");
    await page.goto(PRODUCT);

    await expect(grant(page)).toBeVisible();
    await expect(main(page).getByText("We can show your balance once you grant the permission.")).toBeVisible();
    await expect(main(page).getByText("up to 1,000.00 USDT")).toBeVisible();
    await expect(available(page)).toHaveCount(0);
    await expect(zero(page)).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);

    const navigation = page.waitForRequest((request) => request.isNavigationRequest() && request.frame() === page.mainFrame());
    await grant(page).click();

    expect((await navigation).url()).toBe(GRANT_PAGE);
    await expect(page).toHaveURL(GRANT_PAGE);
    expect(context.pages()).toHaveLength(1);
    expect(asked).toHaveLength(1);

    // Granted there; the person comes back.
    await cookies(context, baseURL, { stub_account: "low" });
    await page.goto(PRODUCT);
    await expect(main(page).getByText("50.00 USDT", { exact: true })).toBeVisible();
    await expect(main(page).getByText("30.00 USDT", { exact: true })).toBeVisible();
    await expect(main(page).getByRole("heading", { name: "Limits of your permission" })).toBeVisible();
    await expect(grant(page)).toHaveCount(0);
    await expect(transfer(page)).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test("should ask again for a permission that lacks an operation", async ({ page, context, baseURL }) => {
    await signIn(context, baseURL, { stub_account: "incomplete" });
    await page.goto(PRODUCT);
    await expect(main(page).getByText("Your permission needs an update")).toBeVisible();
    await expect(grant(page)).toBeVisible();
  });

  test("should not offer the permission while invest cannot ask for it", async ({ page, context, baseURL }) => {
    await signIn(context, baseURL, { stub_account: "no-terms" });
    await page.goto(PRODUCT);
    await expect(main(page).getByText("Invest can't ask for your permission yet")).toBeVisible();
    await expect(grant(page)).toHaveCount(0);
  });

  test("should stay on the page when the grant page is not the wallet's", async ({ page, context, baseURL }) => {
    await signIn(context, baseURL, { stub_account: "foreign-grant" });
    const left = sent(page, "GET", "/wallet/mandate");
    await page.goto(PRODUCT);

    await grant(page).click();

    await expect(page.getByRole("alert").filter({ hasText: "We couldn't open the permission page safely" }).last()).toBeVisible();
    await expect(page).toHaveURL(/\/cabinet\/en\/invest\/quy-nhon$/);
    expect(left).toEqual([]);
  });

  test("should refuse an amount above the balance with the transfer action, and send the purchase once", async ({ page, context, baseURL }) => {
    await signIn(context, baseURL, { stub_account: "low" });
    const purchases = sent(page, "POST", "/api/funds/subscribe");
    await page.goto(PRODUCT);
    await page.getByRole("textbox").fill("100");
    await expect(page.getByRole("status").filter({ hasText: "50.00 USDT short of this" })).toBeVisible();

    await buy(page, "100");

    await expect(refusal(page)).toContainText("There isn't enough money for this on the account that pays for this product.");
    const action = refusal(page).getByRole("button", { name: "Transfer from your main account" });
    await expect(action).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    const popup = page.waitForEvent("popup");
    await action.click();
    const wallet = await popup;
    await expect(wallet).toHaveURL(/^https:\/\/evinvest\.ltd\/wallet\/move\?.*scope=invest/);
    const reread = page.waitForResponse((response) => response.url().includes("/api/account?"));
    await wallet.close();
    await reread;
    await page.waitForLoadState("networkidle");
    expect(purchases).toHaveLength(1);
  });

  test("should say that the amount is above a limit of the permission", async ({ page, context, baseURL }) => {
    await signIn(context, baseURL, { stub_account: "capped" });
    const purchases = sent(page, "POST", "/api/funds/subscribe");
    await page.goto(PRODUCT);

    await buy(page, "100");

    await expect(refusal(page)).toContainText("This amount is above a limit of the permission you gave invest.");
    await expect(refusal(page).getByRole("button", { name: "Transfer from your main account" })).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    expect(purchases).toHaveLength(1);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  for (const [scenario, told] of [
    ["", "7.00 USDT"],
    ["required", "can't ask for it here, so we can't show its balance"],
    ["no-access", "Invest can't see this account"],
  ] as const) {
    test(`should name the SA account and offer no transfer or permission, scenario "${scenario || "active"}"`, async ({ page, context, baseURL }) => {
      await signIn(context, baseURL, { stub_account: scenario });
      await page.goto(SA_PRODUCT);

      await expect(main(page).getByText("This product is paid from your SA account.")).toBeVisible();
      await expect(main(page).getByText(told)).toBeVisible();
      await expect(main(page).getByRole("link", { name: "Manage this account in your EV wallet" })).toHaveAttribute("href", "https://evinvest.ltd/wallet");
      await expect(transfer(page)).toHaveCount(0);
      await expect(grant(page)).toHaveCount(0);
      await expect(available(page)).toHaveCount(scenario === "" ? 1 : 0);
      await expect(zero(page)).toHaveCount(0);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  }

  test("should show no balance and no zero while the account cannot be read, and show it after a retry", async ({ page, context, baseURL }) => {
    await signIn(context, baseURL, { stub_account: "unavailable" });
    await page.goto(PRODUCT);

    await expect(main(page).getByText("We couldn't read this account. Your money is not affected.")).toBeVisible();
    await expect(panelTitle(page)).toBeVisible();
    await expect(available(page)).toHaveCount(0);
    await expect(zero(page)).toHaveCount(0);
    await expect(grant(page)).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await cookies(context, baseURL, { stub_account: "low" });
    await main(page).getByRole("button", { name: "Try again" }).click();
    await expect(main(page).getByText("50.00 USDT", { exact: true })).toBeVisible();
  });
});

test.describe("invest's notification settings", () => {
  const topic = (page: Page) => page.getByRole("switch", { name: "Quy Nhon", exact: true });
  const byEmail = (page: Page) => page.getByRole("switch", { name: "Quy Nhon: also by email" });
  const channels = (page: Page) => page.getByRole("heading", { name: "How invest reaches you" });
  /** Changes of one run of one test are not another's. */
  const run = (testId: string) => ({ stub_run: `${testId}-${Date.now()}` });
  const saved = (page: Page, path: string) => page.waitForResponse((response) => response.url().endsWith(path) && response.request().method() === "POST");

  test("should keep a topic that was switched on with the keyboard across a reload", async ({ page, context, baseURL }, { testId }) => {
    await signIn(context, baseURL, run(testId));
    const errors = collectErrors(page);
    await page.goto(SETTINGS);
    await expect(topic(page)).not.toBeChecked();
    await expect(byEmail(page)).toHaveCount(0);

    let answer = saved(page, "/api/notifications/topics");
    await topic(page).press("Space");
    expect((await answer).status()).toBe(200);
    await expect(byEmail(page)).not.toBeChecked();
    answer = saved(page, "/api/notifications/topics");
    await byEmail(page).click();
    expect((await answer).status()).toBe(200);

    await page.reload();
    await expect(topic(page)).toBeChecked();
    await expect(byEmail(page)).toBeChecked();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });

  // Known defect, of every screen that `PageFrame` animates in and the server renders: the server
  // draws the entrance's offset and a reader with reduced motion hydrates without it. Seen on
  // /settings and /account; the page ends up right. Remove the mark when it is fixed.
  test.fail("should hydrate without a mismatch for a reader who reduces motion", async ({ page, context, baseURL }, { testId }) => {
    await signIn(context, baseURL, run(testId));
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors = collectErrors(page);
    await page.goto(SETTINGS);
    await expect(topic(page)).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(errors.filter((text) => text.includes("didn't match"))).toEqual([]);
  });

  test("should lock a required topic and say why", async ({ page, context, baseURL }, { testId }) => {
    await signIn(context, baseURL, run(testId));
    await page.goto(SETTINGS);

    const locked = page.getByRole("switch", { name: "Fee terms", exact: true });
    await expect(locked).toBeChecked();
    await expect(locked).toBeDisabled();
    await expect(locked).toHaveAccessibleDescription(/Always on\. Reason: you are told before dearer terms bind/);
    await expect(page.getByRole("switch", { name: "Fee terms: also by email" })).toBeDisabled();
  });

  test("should show only the topics while invest has no channels of its own", async ({ page, context, baseURL }, { testId }) => {
    await signIn(context, baseURL, run(testId));
    await page.goto(SETTINGS);

    await expect(page.getByRole("heading", { name: "What to tell you about" })).toBeVisible();
    await expect(topic(page)).toBeVisible();
    await expect(channels(page)).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test("should keep a channel switch across a reload", async ({ page, context, baseURL }, { testId }) => {
    await signIn(context, baseURL, { ...run(testId), stub_notify: "channels" });
    await page.goto(SETTINGS);
    await expect(channels(page)).toBeVisible();
    await expect(page.getByText("This channel is off for your whole EV account")).toBeVisible();
    const telegram = page.getByRole("switch", { name: "Telegram" });
    await expect(telegram).not.toBeChecked();

    const answer = saved(page, "/api/notifications/channels");
    await telegram.click();
    expect((await answer).status()).toBe(200);
    await page.reload();

    await expect(telegram).toBeChecked();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  for (const [scenario, told] of [
    ["not-member", "Your EV account isn't a member of invest yet"],
    ["closed", "Invest is closed and sends no notices."],
  ] as const) {
    test(`should show a message and no switches, scenario "${scenario}"`, async ({ page, context, baseURL }, { testId }) => {
      await signIn(context, baseURL, { ...run(testId), stub_notify: scenario });
      await page.goto(SETTINGS);

      await expect(page.getByRole("main").getByText(told)).toBeVisible();
      await expect(page.getByRole("switch")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  }

  test("should be reached from the account page", async ({ page, context, baseURL }) => {
    await signIn(context, baseURL);
    await page.goto("/cabinet/en/account");
    await page.getByRole("link", { name: "Invest notifications" }).click();
    await expect(page).toHaveURL(/\/cabinet\/en\/settings$/);
  });
});
