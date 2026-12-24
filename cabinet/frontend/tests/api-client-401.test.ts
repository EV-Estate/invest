import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod/mini";

const ANY = z.any();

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
let sentExpected: (string | null)[];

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
  sentExpected = [];
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === SESSION) return next(sessions);
      sent.push(`${init?.method} ${url}`);
      const headers = new Headers(init?.headers);
      sentCsrf.push(headers.get("x-ev-csrf"));
      sentExpected.push(headers.get("x-ev-expected-user"));
      return next(answers);
    }),
  );
});

describe("a 401 from the BFF", () => {
  it("should be healed by a refresh and one replay", async () => {
    sessions = [() => signedIn("a")];
    answers = [refused, () => Response.json({ ok: 1 })];
    const { getJson, currentSession } = await page();
    await expect(getJson("/api/x", ANY)).resolves.toEqual({ ok: 1 });
    expect(sent).toHaveLength(2);
    expect(currentSession().status).toBe("active");
  });

  it("should move the page to guest once for many refused requests", async () => {
    sessions = [() => signedIn("a"), guest];
    answers = [refused];
    const { getJson, changes, SessionExpiredError } = await page();
    const results = await Promise.allSettled([getJson("/api/x", ANY), getJson("/api/y", ANY), getJson("/api/z", ANY)]);
    for (const result of results) expect(result).toMatchObject({ status: "rejected", reason: expect.any(SessionExpiredError) });
    expect(changes).toEqual(["active", "guest"]);
  });

  it("should end a session whose replay is refused too", async () => {
    sessions = [() => signedIn("a")];
    answers = [refused];
    const { getJson, currentSession, SessionExpiredError } = await page();
    await expect(getJson("/api/x", ANY)).rejects.toBeInstanceOf(SessionExpiredError);
    expect(sent).toHaveLength(2);
    expect(currentSession().status).toBe("guest");
  });

  it("should not sign out while the session endpoint cannot answer", async () => {
    sessions = [() => signedIn("a"), () => new Response(null, { status: 503 })];
    answers = [refused];
    const { getJson, currentSession, RequestError } = await page();
    await expect(getJson("/api/x", ANY)).rejects.toBeInstanceOf(RequestError);
    expect(currentSession().status).toBe("active");
  });

  it("should not replay one user's mutation in another's name", async () => {
    sessions = [() => signedIn("a"), () => signedIn("b")];
    answers = [refused, () => Response.json({ ok: 1 })];
    const { postJson, SessionChangedError } = await page();
    await expect(postJson("/api/orders", {}, ANY)).rejects.toBeInstanceOf(SessionChangedError);
    expect(sent).toEqual(["POST /cabinet/api/orders"]);
  });
});

it("should not send a known guest's request at all", async () => {
  sessions = [guest];
  answers = [refused];
  const { getJson, SessionExpiredError } = await page();
  await expect(getJson("/api/x", ANY)).rejects.toBeInstanceOf(SessionExpiredError);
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
    const { postJson, currentUserId, SessionChangedError } = await pageOfA();
    cookieOf("b");
    await expect(postJson("/api/orders", {}, ANY)).rejects.toBeInstanceOf(SessionChangedError);
    expect(sent).toEqual([]);
    expect(currentUserId()).toBe("b");
  });

  it("should send nothing while the BFF cannot say whose cookie it is", async () => {
    sessions = [() => signedIn("a"), () => new Response(null, { status: 503 })];
    answers = [() => Response.json({ ok: 1 })];
    const { postJson } = await pageOfA();
    cookieOf("b");
    await expect(postJson("/api/orders", {}, ANY)).rejects.toMatchObject({ status: 503, code: "err.serverUnavailable" });
    expect(sent).toEqual([]);
  });

  it("should go on, with the new token, when the same user signed in again", async () => {
    sessions = [() => signedIn("a")];
    answers = [() => Response.json({ ok: 1 })];
    const { postJson } = await pageOfA();
    cookieOf("a2");
    await expect(postJson("/api/orders", {}, ANY)).resolves.toEqual({ ok: 1 });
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
    const { postJson, SessionChangedError } = await pageOfA();
    await expect(postJson("/api/orders", {}, ANY)).rejects.toBeInstanceOf(SessionChangedError);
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
    const { getJson, SessionChangedError } = await pageOfA();
    await expect(getJson("/api/x", ANY)).rejects.toBeInstanceOf(SessionChangedError);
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
    await expect(postJson("/api/orders", {}, ANY)).rejects.toBeInstanceOf(SessionExpiredError);
    expect(currentSession().status).toBe("active");
  });
});

describe("the user a mutation is for", () => {
  it("should be named on a POST and not on a read", async () => {
    sessions = [() => signedIn("a")];
    answers = [() => Response.json({ ok: 1 })];
    const { getJson, postJson } = await page();
    await postJson("/api/orders", {}, ANY);
    await getJson("/api/x", ANY);
    expect(sentExpected).toEqual(["a", null]);
  });

  it("should be left out while nobody is known", async () => {
    sessions = [() => new Response(null, { status: 503 })];
    answers = [() => Response.json({ ok: 1 })];
    const { postJson } = await page();
    await postJson("/api/orders", {}, ANY);
    expect(sentExpected).toEqual([null]);
  });

  it("should end in a changed session, not in a second request, when the BFF knows another", async () => {
    sessions = [() => signedIn("a"), () => signedIn("b")];
    answers = [() => Response.json({ error: "another account is signed in now; reload the page", code: "user_mismatch" }, { status: 409 })];
    const { postJson, currentUserId, changes, SessionChangedError } = await page();
    await expect(postJson("/api/orders", {}, ANY)).rejects.toBeInstanceOf(SessionChangedError);
    expect(sent).toHaveLength(1);
    expect(changes).toEqual(["active", "loading", "active"]);
    expect(currentUserId()).toBe("b");
  });

  it("should leave any other 409 to the screen", async () => {
    sessions = [() => signedIn("a")];
    answers = [() => Response.json({ error: "already pending", code: "conflict" }, { status: 409 })];
    const { postJson, changes } = await page();
    await expect(postJson("/api/orders", {}, ANY)).rejects.toMatchObject({ name: "RequestError", status: 409, message: "already pending", apiCode: "conflict" });
    expect(changes).toEqual(["active"]);
  });
});

describe("an error of the BFF", () => {
  const failing = async (status: number, body: unknown, method: "GET" | "POST" = "POST") => {
    sessions = [() => signedIn("a")];
    answers = [() => Response.json(body, { status })];
    const { getJson, postJson, currentSession } = await page();
    const error: unknown = await (method === "GET" ? getJson("/api/x", ANY) : postJson("/api/x", {}, ANY)).catch((cause: unknown) => cause);
    return { error, state: currentSession().status };
  };

  it.each([
    { error: "sign-in is unavailable, try again", code: "session_unavailable" },
    { error: "request failed", code: "unavailable" },
  ])("should offer another try, once sent and still signed in, for a mutation refused with $code", async (body) => {
    const { error, state } = await failing(503, body);
    expect(error).toMatchObject({ status: 503, code: "err.serverUnavailable", apiCode: body.code });
    expect(sent).toHaveLength(1);
    expect(state).toBe("active");
  });

  it("should end the session when concierge has refused the user", async () => {
    sessions = [() => signedIn("a"), guest];
    answers = [() => Response.json({ error: "unauthenticated", code: "unauthenticated" }, { status: 401 })];
    const { postJson, currentSession, SessionExpiredError } = await page();
    await expect(postJson("/api/orders", {}, ANY)).rejects.toBeInstanceOf(SessionExpiredError);
    expect(sent).toHaveLength(1);
    expect(currentSession().status).toBe("guest");
  });

  it("should keep the BFF's own sentence, with its code beside it", async () => {
    const { error } = await failing(412, { error: "book closed", code: "failed_precondition" });
    expect(error).toMatchObject({ message: "book closed", code: null, apiCode: "failed_precondition" });
  });

  it("should word an answer of the router by its status", async () => {
    const { error } = await failing(404, { error: "not found", code: "not_found" }, "GET");
    expect(error).toMatchObject({ code: "err.notFound", apiCode: "not_found" });
  });

  it.each([{ error: "x", code: "a_new_code" }, { error: "x", code: 7 }, { error: "x" }])("should not take %j for a code it knows", async (body) => {
    const { error } = await failing(400, body);
    expect(error).toMatchObject({ message: "x", apiCode: null });
  });
});

describe("cookies that outlive or miss their session", () => {
  const cookieIs = (token: string | null) => vi.stubGlobal("document", { cookie: token === null ? "" : `invest_csrf=${token}` });
  /** Counts the reads of the session endpoint. */
  const counted = (...list: Answer[]) => {
    const reads = { count: 0 };
    sessions = list.map((answer) => () => {
      reads.count += 1;
      return answer();
    });
    return reads;
  };

  it("should leave a guest with a stale token a guest, on one read", async () => {
    cookieIs("csrf-old");
    const reads = counted(guest);
    answers = [refused];
    const { getJson, sessionCookieMoved, changes, SessionExpiredError } = await page();
    await expect(getJson("/api/x", ANY)).rejects.toBeInstanceOf(SessionExpiredError);
    await expect(getJson("/api/y", ANY)).rejects.toBeInstanceOf(SessionExpiredError);
    expect(sent).toEqual([]);
    expect(reads.count).toBe(1);
    expect(sessionCookieMoved()).toBe(false);
    expect(changes).toEqual(["guest"]);
  });

  it("should send a mutation with the token the session's own answer brought", async () => {
    const reads = counted(() => {
      if (document.cookie === "") cookieIs("minted");
      return signedIn("a");
    });
    answers = [() => Response.json({ ok: 1 })];
    const { postJson, changes } = await page();
    await expect(postJson("/api/orders", {}, ANY)).resolves.toEqual({ ok: 1 });
    await postJson("/api/orders", {}, ANY);
    expect(sentCsrf).toEqual(["minted", "minted"]);
    // The new token could as well be another sign-in's, so it is asked about once more.
    expect(reads.count).toBe(2);
    expect(changes).toEqual(["active"]);
  });

  it("should take a token minted under an open page for the same session", async () => {
    cookieIs("csrf-a");
    const reads = counted(() => {
      if (document.cookie === "") cookieIs("minted");
      return signedIn("a");
    });
    answers = [() => Response.json({ ok: 1 })];
    const { postJson, changes } = await page();
    await postJson("/api/orders", {}, ANY);
    cookieIs(null);
    await expect(postJson("/api/orders", {}, ANY)).resolves.toEqual({ ok: 1 });
    expect(sentCsrf).toEqual(["csrf-a", "minted"]);
    expect(reads.count).toBe(3);
    expect(changes).toEqual(["active"]);
  });

  it("should become a guest once when the session dies and its cookies stay", async () => {
    cookieIs("csrf-a");
    const reads = counted(() => signedIn("a"), guest);
    answers = [() => Response.json({ ok: 1 }), refused];
    const { getJson, postJson, sessionCookieMoved, changes, SessionExpiredError } = await page();
    await getJson("/api/x", ANY);
    await expect(postJson("/api/orders", {}, ANY)).rejects.toBeInstanceOf(SessionExpiredError);
    await expect(getJson("/api/x", ANY)).rejects.toBeInstanceOf(SessionExpiredError);
    expect(sent).toHaveLength(2);
    expect(reads.count).toBe(2);
    expect(sessionCookieMoved()).toBe(false);
    expect(changes).toEqual(["active", "guest"]);
  });
});
