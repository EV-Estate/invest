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
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === SESSION) return next(sessions);
      sent.push(`${init?.method} ${url}`);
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
