import { describe, expect, it, vi } from "vitest";

import { parseSessionMessage, type SessionChannel } from "@/shared/lib/session-channel";
import { STALE_MS, createSessionStore } from "@/shared/lib/session";
import { GUEST, parseSession, sessionEffect, type SettledSession } from "@/shared/lib/session-state";

const user = (userId: string, status = "active") => ({ userId, email: `${userId}@example.com`, emailVerified: true, status, role: "investor", isAdmin: false, roleIsBreakGlass: false });
const active = (userId: string): SettledSession => ({ status: "active", user: user(userId), permissions: [] });

/** Tabs of one browser: they share the cookie (`browser.session`) and the channel. */
function browserWith(session: SettledSession | null) {
  const browser = { session };
  const posts: (string | null)[] = [];
  const heard = new Map<object, (userId: string | null) => void>();
  const openTab = () => {
    const self = {};
    const channel: SessionChannel = {
      post(userId) {
        posts.push(userId);
        for (const [tab, listener] of heard) if (tab !== self) listener(userId);
      },
      listen: (listener) => void heard.set(self, listener),
    };
    const read = vi.fn(async () => browser.session);
    return { read, store: createSessionStore({ read, channel }) };
  };
  return { browser, posts, openTab };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("parseSession", () => {
  it("should read a guest, an active and a suspended session", () => {
    expect(parseSession({ authenticated: false, permissions: [] })).toEqual({ status: "guest" });
    expect(parseSession({ authenticated: true, permissions: ["p"], user: user("a") })).toEqual({ status: "active", user: user("a"), permissions: ["p"] });
    expect(parseSession({ authenticated: true, permissions: ["p"], user: user("a", "disabled") })).toEqual({ status: "forbidden", user: user("a", "disabled") });
  });

  it.each([null, "x", {}, { authenticated: true }, { authenticated: true, permissions: [], user: { userId: "" } }, { authenticated: true, user: user("a") }])("should call %j unknown, not a guest", (body) => {
    expect(parseSession(body)).toBeNull();
  });

  it("should not take a truthy flag for an admin", () => {
    expect(parseSession({ authenticated: true, permissions: [], user: { ...user("a"), isAdmin: "yes" } })).toMatchObject({ user: { isAdmin: false } });
  });
});

describe("sessionEffect", () => {
  it("should keep the first answer's reads and claim them for the user", () => {
    expect(sessionEffect(active("a"), undefined)).toEqual({ caches: { kind: "adopt", userId: "a" }, page: "keep" });
  });

  it("should clear and reload when one account follows another", () => {
    expect(sessionEffect(active("b"), "a")).toEqual({ caches: { kind: "clear" }, page: "reload" });
  });

  it.each([{ status: "loading" }, { status: "unavailable" }, GUEST] as const)("should clear the caches when the session becomes %j", (state) => {
    expect(sessionEffect(state, "a").caches).toEqual({ kind: "clear" });
  });

  it("should drop the server-rendered pages on a sign-out and on a sign-in", () => {
    expect(sessionEffect(GUEST, "a").page).toBe("refresh");
    expect(sessionEffect(active("a"), null).page).toBe("refresh");
  });
});

describe("the session store", () => {
  it("should start at loading and settle once for concurrent readers", async () => {
    const { store, read } = browserWith(active("a")).openTab();
    expect(store.current()).toEqual({ status: "loading" });
    await Promise.all([store.refresh(), store.refresh(), store.ensureFresh()]);
    expect(store.current()).toEqual(active("a"));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("should be unavailable when the first read fails and recover on a retry", async () => {
    const { browser, openTab } = browserWith(null);
    const { store } = openTab();
    await store.refresh();
    expect(store.current().status).toBe("unavailable");
    browser.session = active("a");
    await store.refresh();
    expect(store.current()).toEqual(active("a"));
  });

  it("should keep a known session through a failed read", async () => {
    const { browser, openTab } = browserWith(active("a"));
    const { store } = openTab();
    await store.refresh();
    browser.session = null;
    await store.refresh();
    expect(store.current()).toEqual(active("a"));
  });

  it("should expire once, however many requests were refused", async () => {
    const { posts, openTab } = browserWith(active("a"));
    const { store } = openTab();
    await store.refresh();
    const listener = vi.fn();
    store.subscribe(listener);
    store.expire();
    store.expire();
    expect(listener).toHaveBeenCalledExactlyOnceWith(GUEST, "a");
    expect(posts).toEqual(["a", null]);
  });

  it("should not let a read that began before a sign-out bring the session back", async () => {
    const { store } = browserWith(active("a")).openTab();
    const late = store.refresh();
    store.expire();
    expect(await late).toBeNull();
    expect(store.current()).toEqual(GUEST);
  });

  it("should read again only once the last answer is stale", async () => {
    let at = 1_000_000;
    const read = vi.fn(async () => active("a"));
    const store = createSessionStore({ read, now: () => at });
    await store.ensureFresh();
    await store.ensureFresh();
    expect(read).toHaveBeenCalledTimes(1);
    at += STALE_MS;
    await store.ensureFresh();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("the cookie a session was read with", () => {
  it("should count as moved when it is replaced, a read that was already running included", async () => {
    let cookie: string | null = "one";
    let answer: (session: SettledSession) => void = () => undefined;
    const store = createSessionStore({ read: () => new Promise((resolve) => (answer = resolve)), cookie: () => cookie });
    const reading = store.refresh();
    expect(store.cookieMoved()).toBe(false);
    cookie = "two";
    answer(active("a"));
    await reading;
    expect(store.cookieMoved()).toBe(true);

    const again = store.refresh();
    answer(active("a"));
    await again;
    expect(store.cookieMoved()).toBe(false);
  });

  it("should not matter to a guest", async () => {
    let cookie: string | null = "one";
    const store = createSessionStore({ read: async () => GUEST, cookie: () => cookie });
    await store.refresh();
    cookie = null;
    expect(store.cookieMoved()).toBe(false);
  });
});

describe("tabs of one browser", () => {
  async function twoTabs(session: SettledSession) {
    const { browser, posts, openTab } = browserWith(session);
    const [one, two] = [openTab(), openTab()];
    await one.store.refresh();
    await two.store.refresh();
    await settled();
    posts.length = 0;
    return { browser, posts, one, two };
  }

  it("should sign the other tab out, without an answer that echoes back", async () => {
    const { browser, posts, one, two } = await twoTabs(active("a"));
    browser.session = GUEST;
    one.store.expire();
    expect(two.store.current().status).toBe("loading");
    await settled();
    expect(two.store.current()).toEqual(GUEST);
    expect(posts).toEqual([null]);
  });

  it("should pass on a sign-in and an account switch", async () => {
    const { browser, one, two } = await twoTabs(GUEST);
    for (const id of ["a", "b"]) {
      browser.session = active(id);
      await one.store.refresh();
      await settled();
      expect(two.store.current()).toEqual(active(id));
    }
  });

  it("should remember whose page it was while it asks again", async () => {
    const { browser, one, two } = await twoTabs(active("a"));
    const changes = vi.fn();
    two.store.subscribe(changes);
    browser.session = active("b");
    await one.store.refresh();
    await settled();
    expect(changes.mock.calls).toEqual([[{ status: "loading" }, "a"], [active("b"), "a"]]);
  });

  it("should believe the BFF, not the message", async () => {
    const { one, two } = await twoTabs(active("a"));
    one.store.expire();
    await settled();
    expect(two.store.current()).toEqual(active("a"));
  });

  it("should not read again for a user it already knows", async () => {
    const { openTab } = browserWith(active("a"));
    const [one, two] = [openTab(), openTab()];
    await one.store.refresh();
    await settled();
    const before = one.read.mock.calls.length;
    await two.store.refresh();
    await settled();
    expect(one.read).toHaveBeenCalledTimes(before);
  });
});

describe("parseSessionMessage", () => {
  it("should read a user id or a guest", () => {
    expect(parseSessionMessage({ type: "session", userId: "a" })).toBe("a");
    expect(parseSessionMessage({ type: "session", userId: null })).toBeNull();
  });

  it.each([null, "a", {}, { type: "other", userId: "a" }, { type: "session" }, { type: "session", userId: "" }, { type: "session", userId: 1 }])("should ignore %j", (data) => {
    expect(parseSessionMessage(data)).toBeUndefined();
  });
});
