import { beforeEach, describe, expect, it, vi } from "vitest";

const LOGOUT = "/cabinet/api/auth/logout";
const PENDING = "ev.cabinet.sign-out-pending";
const user = { userId: "a", email: "a@example.com", emailVerified: true, status: "active", role: "investor", isAdmin: false, roleIsBreakGlass: false };

let store: Map<string, string>;
let alive: boolean;
let logouts: (() => Response)[];
let requests: { csrf: string | null; keepalive: boolean | undefined; pending: boolean }[];
const assign = vi.fn();

const done = () => {
  alive = false;
  return new Response(null, { status: 204 });
};
const broken = () => new Response(null, { status: 500 });
const dropped = (): Response => {
  throw new TypeError("Failed to fetch");
};
const cookie = (token: string | null) => vi.stubGlobal("document", { cookie: token === null ? "" : `invest_csrf=${token}` });

async function page() {
  vi.resetModules();
  const [feature, session] = [await import("@/features/sign-out/model/sign-out"), await import("@/shared/lib/session")];
  await session.refreshSession();
  return { ...feature, ...session };
}

beforeEach(() => {
  store = new Map();
  alive = true;
  requests = [];
  assign.mockReset();
  cookie("token-a");
  const sessionStorage = {
    get length() {
      return store.size;
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("window", { sessionStorage, location: { origin: "https://invest.test", assign } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== LOGOUT) return Response.json(alive ? { authenticated: true, permissions: [], user } : { authenticated: false, permissions: [] });
      requests.push({ csrf: new Headers(init?.headers).get("x-ev-csrf"), keepalive: init?.keepalive, pending: store.has(PENDING) });
      const answer = logouts.shift();
      if (!answer) throw new Error("no logout scripted");
      return answer();
    }),
  );
});

describe("signOut", () => {
  it("should end the session and leave for concierge's confirm page", async () => {
    logouts = [done];
    const { signOut, currentSession, signOutFailed } = await page();
    await signOut();
    expect(requests).toEqual([{ csrf: "token-a", keepalive: true, pending: true }]);
    expect(currentSession().status).toBe("guest");
    expect(signOutFailed()).toBe(false);
    expect(store.has(PENDING)).toBe(false);
    expect(assign).toHaveBeenCalledOnce();
  });

  it.each([
    ["an error answer", broken],
    ["a dropped connection", dropped],
  ])("should try once more after %s", async (_, first) => {
    logouts = [first, done];
    const { signOut, currentSession } = await page();
    await signOut();
    expect(requests).toHaveLength(2);
    expect(currentSession().status).toBe("guest");
  });

  it("should stay signed in and say so when the session is still alive", async () => {
    logouts = [broken, broken];
    const { signOut, currentSession, signOutFailed } = await page();
    await signOut();
    expect(currentSession().status).toBe("active");
    expect(signOutFailed()).toBe(true);
    expect(store.get(PENDING)).toBe("token-a");
    expect(assign).not.toHaveBeenCalled();
  });

  it("should count a refusal as done when the BFF knows no session any more", async () => {
    logouts = [broken, broken];
    const { signOut, currentSession, signOutFailed } = await page();
    alive = false;
    await signOut();
    expect(currentSession().status).toBe("guest");
    expect(signOutFailed()).toBe(false);
    expect(assign).toHaveBeenCalledOnce();
  });
});

describe("finishSignOut", () => {
  it("should repeat a sign-out the last page could not confirm", async () => {
    store.set(PENDING, "token-a");
    logouts = [done];
    const { finishSignOut, currentSession } = await page();
    await finishSignOut();
    expect(currentSession().status).toBe("guest");
    expect(store.has(PENDING)).toBe(false);
  });

  it.each(["token-b", null])("should leave a session with the token %j alone", async (token) => {
    store.set(PENDING, "token-a");
    logouts = [];
    cookie(token);
    const { finishSignOut, currentSession } = await page();
    await finishSignOut();
    expect(requests).toEqual([]);
    expect(currentSession().status).toBe("active");
    expect(store.has(PENDING)).toBe(false);
  });

  it("should keep the mark while the sign-out keeps failing", async () => {
    store.set(PENDING, "token-a");
    logouts = [broken, broken];
    const { finishSignOut, currentSession } = await page();
    await finishSignOut();
    expect(currentSession().status).toBe("active");
    expect(store.get(PENDING)).toBe("token-a");
  });

  it("should do nothing without a mark", async () => {
    logouts = [];
    const { finishSignOut } = await page();
    await finishSignOut();
    expect(requests).toEqual([]);
  });
});
