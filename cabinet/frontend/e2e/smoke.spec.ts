import { type BrowserContext, type Page, expect, test } from "@playwright/test";

const PAGES = ["/cabinet/en", "/cabinet/en/invest", "/cabinet/en/wallet", "/cabinet/en/account"];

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
  test.beforeEach(async ({ context }, { project }) => {
    test.skip(project.name !== "desktop-1440", "the account menu is in the desktop top bar");
    await stubExternal(context, new Set());
  });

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
