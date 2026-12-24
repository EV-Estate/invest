import { beforeEach, describe, expect, it, vi } from "vitest";

const user = (userId: string) => ({ userId, email: "x@example.com", emailVerified: true, status: "active", role: "investor", isAdmin: false, roleIsBreakGlass: false });
const signedIn = (userId: string) => Response.json({ authenticated: true, permissions: [], user: user(userId) });
const guest = () => Response.json({ authenticated: false, permissions: [] });
const refused = () => Response.json({ error: "unauthenticated" }, { status: 401 });

type Answer = () => Response;
const SESSION = "/cabinet/api/auth/session";
let sessions: Answer[];
let answers: Answer[];
let sent: string[];
let sentCsrf: (string | null)[];

/** The last answer of a list repeats. */
const next = (list: Answer[]): Response => {
  const answer = list.length > 1 ? list.shift() : list[0];
  if (!answer) throw new Error("no answer scripted");
  return answer();
};

// The store and the client are one page's module state, so every test loads its own.
async function page() {
  vi.resetModules();
  const [client, session] = [await import("@/shared/lib/api-client"), await import("@/shared/lib/session")];
  const changes: string[] = [];
  session.onSessionChange((state) => changes.push(state.status));
  return { ...client, ...session, changes };
}

beforeEach(() => {
  sent = [];
  sentCsrf = [];
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === SESSION) return next(sessions);
      sent.push(`${init?.method} ${url}`);
      sentCsrf.push(new Headers(init?.headers).get("x-ev-csrf"));
      return next(answers);
    }),
  );
});

describe("a 401 from the BFF", () => {
  it("should be healed by a refresh and one replay", async () => {
    sessions = [() => signedIn("a")];
    answers = [refused, () => Response.json({ ok: 1 })];
    const { getJson, currentSession } = await page();
    await expect(getJson("/api/x")).resolves.toEqual({ ok: 1 });
    expect(sent).toHaveLength(2);
    expect(currentSession().status).toBe("active");
  });

  it("should move the page to guest once for many refused requests", async () => {
    sessions = [() => signedIn("a"), guest];
    answers = [refused];
    const { getJson, changes, SessionExpiredError } = await page();
    const results = await Promise.allSettled([getJson("/api/x"), getJson("/api/y"), getJson("/api/z")]);
    for (const result of results) expect(result).toMatchObject({ status: "rejected", reason: expect.any(SessionExpiredError) });
    expect(changes).toEqual(["active", "guest"]);
  });

  it("should end a session whose replay is refused too", async () => {
    sessions = [() => signedIn("a")];
    answers = [refused];
    const { getJson, currentSession, SessionExpiredError } = await page();
    await expect(getJson("/api/x")).rejects.toBeInstanceOf(SessionExpiredError);
    expect(sent).toHaveLength(2);
    expect(currentSession().status).toBe("guest");
  });

  it("should not sign out while the session endpoint cannot answer", async () => {
    sessions = [() => signedIn("a"), () => new Response(null, { status: 503 })];
    answers = [refused];
    const { getJson, currentSession, RequestError } = await page();
    await expect(getJson("/api/x")).rejects.toBeInstanceOf(RequestError);
    expect(currentSession().status).toBe("active");
  });

  it("should not replay one user's mutation in another's name", async () => {
    sessions = [() => signedIn("a"), () => signedIn("b")];
    answers = [refused, () => Response.json({ ok: 1 })];
    const { postJson, SessionExpiredError } = await page();
    await expect(postJson("/api/orders", {})).rejects.toBeInstanceOf(SessionExpiredError);
    expect(sent).toEqual(["POST /cabinet/api/orders"]);
  });
});

it("should not send a known guest's request at all", async () => {
  sessions = [guest];
  answers = [refused];
  const { getJson, SessionExpiredError } = await page();
  await expect(getJson("/api/x")).rejects.toBeInstanceOf(SessionExpiredError);
  expect(sent).toEqual([]);
});

// Node has no `window`, so the store opens no channel: these tabs hear nothing of each other.
describe("a session cookie replaced by another tab, unheard", () => {
  const cookieOf = (user: string) => vi.stubGlobal("document", { cookie: `invest_csrf=csrf-${user}` });

  async function pageOfA() {
    cookieOf("a");
    const opened = await page();
    await opened.refreshSession();
    return opened;
  }

  it("should not send one user's mutation on another's session", async () => {
    sessions = [() => signedIn("a"), () => signedIn("b")];
    answers = [() => Response.json({ ok: 1 })];
    const { postJson, currentUserId, SessionExpiredError } = await pageOfA();
    cookieOf("b");
    await expect(postJson("/api/orders", {})).rejects.toBeInstanceOf(SessionExpiredError);
    expect(sent).toEqual([]);
    expect(currentUserId()).toBe("b");
  });

  it("should send nothing while the BFF cannot say whose cookie it is", async () => {
    sessions = [() => signedIn("a"), () => new Response(null, { status: 503 })];
    answers = [() => Response.json({ ok: 1 })];
    const { postJson, SessionExpiredError } = await pageOfA();
    cookieOf("b");
    await expect(postJson("/api/orders", {})).rejects.toBeInstanceOf(SessionExpiredError);
    expect(sent).toEqual([]);
  });

  it("should go on, with the new token, when the same user signed in again", async () => {
    sessions = [() => signedIn("a")];
    answers = [() => Response.json({ ok: 1 })];
    const { postJson } = await pageOfA();
    cookieOf("a2");
    await expect(postJson("/api/orders", {})).resolves.toEqual({ ok: 1 });
    expect(sentCsrf).toEqual(["csrf-a2"]);
  });

  it("should not replay a refused mutation on the new session", async () => {
    sessions = [() => signedIn("a"), () => signedIn("b")];
    answers = [
      () => {
        cookieOf("b");
        return refused();
      },
      () => Response.json({ ok: 1 }),
    ];
    const { postJson, SessionExpiredError } = await pageOfA();
    await expect(postJson("/api/orders", {})).rejects.toBeInstanceOf(SessionExpiredError);
    expect(sent).toHaveLength(1);
  });

  it("should not hand another user's figures to the page that asked", async () => {
    sessions = [() => signedIn("a"), () => signedIn("b")];
    answers = [
      () => {
        cookieOf("b");
        return Response.json({ balance: "b's" });
      },
    ];
    const { getJson, SessionExpiredError } = await pageOfA();
    await expect(getJson("/api/x")).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it("should not end the newer session for a replay the older one was refused", async () => {
    sessions = [() => signedIn("a")];
    answers = [
      refused,
      () => {
        cookieOf("b");
        return refused();
      },
    ];
    const { postJson, currentSession, SessionExpiredError } = await pageOfA();
    await expect(postJson("/api/orders", {})).rejects.toBeInstanceOf(SessionExpiredError);
    expect(currentSession().status).toBe("active");
  });
});
