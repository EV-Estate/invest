import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiErrorCode } from "@/shared/contracts";
import { RequestError } from "@/shared/lib/api-client";
import { type Intent, INTENT_MAX_AGE_MS, type MoneyOperation } from "@/shared/lib/idempotency";
import { adoptResources, clearResources, resetResourcesForTests } from "@/shared/lib/resource";
import { createSubmission } from "@/shared/lib/use-submission";

import { MemoryStorage } from "./memory-storage";

/** `localStorage`: what every tab sees. */
let storage: MemoryStorage;
let tab: EventTarget;
let clock: number;
let user: string | null;
/** Every request that left the page, and what each is answered with, in order. */
let sent: Intent[];
let answers: (() => Promise<string>)[];

const ok = async () => "done";
const lost = async () => {
  throw new TypeError("Failed to fetch");
};
const refused = (code: ApiErrorCode) => async () => {
  throw new RequestError("x", 400, null, {}, code);
};

/** A form as one page load mounts it: only the storage outlives it. */
function mount(operation: MoneyOperation = "subscribe", service = "quy-nhon") {
  const form = createSubmission({
    operation,
    service,
    user: () => user,
    now: () => clock,
    send: (intent) => {
      sent.push(intent);
      return (answers.shift() ?? ok)();
    },
  });
  form.restore();
  return form;
}

const intents = () => [...storage.map.keys()].filter((key) => key.startsWith("ev.cabinet.intent:"));
/** The browser tells a tab about an entry only when another tab changed it. */
const changedElsewhere = (key: string | null) => tab.dispatchEvent(Object.assign(new Event("storage"), { key }));
const keys = () => sent.map(({ key }) => key);

beforeEach(() => {
  storage = new MemoryStorage();
  tab = Object.assign(new EventTarget(), { localStorage: storage, sessionStorage: new MemoryStorage() });
  vi.stubGlobal("window", tab);
  resetResourcesForTests();
  clock = 1_800_000_000_000;
  user = "a";
  sent = [];
  answers = [];
});
afterEach(() => vi.unstubAllGlobals());

describe("a submission", () => {
  it("should send one request for two clicks in one frame", async () => {
    const form = mount();
    const [first, second] = await Promise.all([form.submit("100"), form.submit("100")]);
    expect([first, second]).toEqual(["done", null]);
    expect(sent).toHaveLength(1);
  });

  it("should say that it is in flight, and be idle after its answer", async () => {
    const form = mount();
    const states: boolean[] = [];
    form.subscribe(() => states.push(form.state().submitting));
    await form.submit("100");
    expect(states).toEqual([true, false]);
    expect(form.state()).toEqual({ submitting: false, error: null, pending: null });
  });

  it("should use a new key after a success", async () => {
    const form = mount();
    await form.submit("100");
    await form.submit("100");
    expect(new Set(keys()).size).toBe(2);
  });

  it("should keep the key while nobody knows the outcome", async () => {
    answers = [lost, refused("unavailable")];
    const form = mount();
    await form.submit("100");
    expect(form.state()).toMatchObject({ submitting: false, error: expect.any(TypeError), pending: { amount: "100" } });
    await form.submit("100");
    await form.retry();
    expect(sent).toHaveLength(3);
    expect(new Set(keys()).size).toBe(1);
  });

  it("should use a new key after a refusal", async () => {
    answers = [refused("insufficient_funds")];
    const form = mount();
    await form.submit("100");
    expect(form.state()).toMatchObject({ error: expect.any(RequestError), pending: null });
    await form.submit("100");
    expect(new Set(keys()).size).toBe(2);
  });

  it("should forget a refusal the reader has seen, and not a request without a verdict", async () => {
    answers = [refused("insufficient_funds"), lost];
    const form = mount();
    await form.submit("100");
    form.dismiss();
    expect(form.state()).toEqual({ submitting: false, error: null, pending: null });
    await form.submit("100");
    form.dismiss();
    expect(form.state()).toMatchObject({ error: expect.any(TypeError), pending: { amount: "100" } });
  });

  it("should do nothing on a retry with nothing to retry", async () => {
    await expect(mount().retry()).resolves.toBeNull();
    expect(sent).toEqual([]);
  });
});

describe("a request without a verdict, after a reload", () => {
  const loseOne = async (amount = "100") => {
    answers = [lost];
    await mount().submit(amount);
  };

  it("should be shown, and sent again as it was", async () => {
    await loseOne();
    const form = mount();
    expect(form.state()).toMatchObject({ submitting: false, error: null, pending: { amount: "100", service: "quy-nhon", operation: "subscribe", userId: "a" } });
    await expect(form.retry()).resolves.toBe("done");
    expect(sent[1]).toEqual(sent[0]);
  });

  it("should keep its key when the reader types the same amount instead", async () => {
    await loseOne();
    await mount().submit("100");
    expect(new Set(keys()).size).toBe(1);
  });

  it("should be there when the page was reloaded before any answer", async () => {
    answers = [() => new Promise(() => undefined)];
    void mount().submit("100");
    expect(mount().state().pending?.key).toBe(sent[0]?.key);
  });

  it("should be found once the user is known", async () => {
    await loseOne();
    user = null;
    const form = mount();
    expect(form.state().pending).toBeNull();
    user = "a";
    form.restore();
    expect(form.state().pending).not.toBeNull();
  });

  it("should be found by a submit that came before the restore", async () => {
    await loseOne();
    user = null;
    const form = mount();
    user = "a";
    await form.submit("100");
    expect(new Set(keys()).size).toBe(1);
  });

  it.each([
    ["a success", ok],
    ["a refusal", refused("stale_nav")],
  ])("should be forgotten after %s", async (_, answer) => {
    await loseOne();
    answers = [answer];
    await mount().retry();
    expect(intents()).toEqual([]);
    expect(mount().state().pending).toBeNull();
  });

  it.each<ApiErrorCode>(["stale_nav", "money_unavailable", "idempotency_conflict", "invalid_idempotency_key"])("should not meet %s twice: nothing is sent by itself, and the next try has a new key", async (code) => {
    await loseOne();
    answers = [refused(code), ok];
    const form = mount();
    await form.retry();
    expect(sent).toHaveLength(2);
    expect(form.state()).toMatchObject({ submitting: false, error: { apiCode: code }, pending: null });
    await expect(form.retry()).resolves.toBeNull();
    expect(sent).toHaveLength(2);
    await expect(form.submit("100")).resolves.toBe("done");
    expect(keys()[1]).toBe(keys()[0]);
    expect(keys()[2]).not.toBe(keys()[0]);
  });

  it("should stay after another lost answer", async () => {
    await loseOne();
    answers = [lost];
    await mount().retry();
    await mount().retry();
    expect(sent).toHaveLength(3);
    expect(new Set(keys()).size).toBe(1);
  });

  it("should be replaced by a request for another amount", async () => {
    await loseOne();
    answers = [lost];
    await mount().submit("101");
    expect(keys()[1]).not.toBe(keys()[0]);
    expect(mount().state().pending?.amount).toBe("101");
  });

  it("should not be offered on another product, nor be replaced by a request for it", async () => {
    await loseOne();
    const other = mount("subscribe", "da-nang");
    expect(other.state().pending).toBeNull();
    expect(mount().state().pending).not.toBeNull();
    answers = [lost];
    await other.submit("100");
    expect(keys()[1]).not.toBe(keys()[0]);
    expect(mount().state().pending?.key).toBe(keys()[0]);
    expect(mount("subscribe", "da-nang").state().pending?.key).toBe(keys()[1]);
  });

  it("should not touch the other operation", async () => {
    await loseOne();
    const redeem = mount("redeem");
    expect(redeem.state().pending).toBeNull();
    await redeem.submit("100");
    expect(keys()[1]).not.toBe(keys()[0]);
    expect(mount().state().pending).not.toBeNull();
  });

  it("should expire, on a new page and on an open one", async () => {
    await loseOne();
    const open = mount();
    clock += INTENT_MAX_AGE_MS + 1;
    await expect(open.retry()).resolves.toBeNull();
    expect(open.state().pending).toBeNull();
    expect(sent).toHaveLength(1);
    expect(mount().state().pending).toBeNull();
    expect(intents()).toEqual([]);
  });

  it("should not live longer because it was tried again", async () => {
    await loseOne();
    clock += INTENT_MAX_AGE_MS;
    answers = [lost];
    await mount().retry();
    clock += 1;
    expect(mount().state().pending).toBeNull();
  });

  it("should not be another user's", async () => {
    await loseOne();
    const open = mount();
    user = "b";
    expect(mount().state().pending).toBeNull();
    await expect(open.retry()).resolves.toBeNull();
    await mount().submit("100");
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it("should keep its key when the session was lost and the same user is back", async () => {
    adoptResources("a");
    await loseOne();
    // What the page does for a guest, a session it cannot read, and a sign-out.
    clearResources();
    user = null;
    expect(mount().state().pending).toBeNull();
    adoptResources("a");
    user = "a";
    await mount().submit("100");
    expect(sent).toHaveLength(2);
    expect(new Set(keys()).size).toBe(1);
  });

  it("should be removed when another user takes the browser over, and theirs be kept", async () => {
    adoptResources("a");
    await loseOne();
    user = "b";
    await loseOne("7");
    // A new tab: nothing in it says who was here before.
    tab = Object.assign(new EventTarget(), { localStorage: storage, sessionStorage: new MemoryStorage() });
    vi.stubGlobal("window", tab);
    resetResourcesForTests();
    adoptResources("b");
    expect(intents()).toEqual(["ev.cabinet.intent:b:subscribe:quy-nhon"]);
  });

  it("should be shown in a second tab", async () => {
    await loseOne();
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: storage, sessionStorage: new MemoryStorage() }));
    expect(mount().state().pending?.key).toBe(keys()[0]);
  });

  it("should appear in an open form when another tab sends it, and go when that tab has the answer", async () => {
    const open = mount();
    const stop = open.watch();
    await loseOne();
    const [entry = null] = intents();
    changedElsewhere(entry);
    expect(open.state().pending?.key).toBe(keys()[0]);
    await mount().retry();
    changedElsewhere(entry);
    expect(open.state()).toEqual({ submitting: false, error: null, pending: null });
    stop();
    await loseOne();
    changedElsewhere(entry);
    expect(open.state().pending).toBeNull();
  });

  it("should stay in the form that sent it, whatever another tab does", async () => {
    answers = [lost];
    const form = mount();
    const stop = form.watch();
    await form.submit("100");
    storage.map.clear();
    changedElsewhere(null);
    await form.submit("100");
    expect(new Set(keys()).size).toBe(1);
    stop();
  });

  it("should not be removed by the answer to an older request", async () => {
    let answerFirst: (value: string) => void = () => undefined;
    answers = [() => new Promise((resolve) => (answerFirst = resolve)), lost];
    const first = mount().submit("100");
    await mount().submit("200");
    answerFirst("done");
    await first;
    expect(mount().state().pending?.amount).toBe("200");
  });

  it.each(["not json", "{}", JSON.stringify({ key: "x", operation: "subscribe", service: "quy-nhon", amount: "100", userId: "a", createdAt: 1 }), "null"])("should ignore and remove a damaged entry: %s", (raw) => {
    storage.setItem("ev.cabinet.intent:a:subscribe:quy-nhon", raw);
    expect(mount().state().pending).toBeNull();
    expect(intents()).toEqual([]);
  });

  it("should still retry with the same key when the storage is blocked", async () => {
    storage.setItem = () => {
      throw new Error("quota");
    };
    answers = [lost];
    const form = mount();
    await form.submit("100");
    await form.retry();
    expect(sent).toHaveLength(2);
    expect(new Set(keys()).size).toBe(1);
  });
});
