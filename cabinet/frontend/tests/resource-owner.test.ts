import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adoptResources, clearResources, defineResource, resetResourcesForTests } from "@/shared/lib/resource";

class MemoryStorage {
  readonly map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key = (index: number) => [...this.map.keys()][index] ?? null;
  getItem = (key: string) => this.map.get(key) ?? null;
  setItem = (key: string, value: string) => void this.map.set(key, value);
  removeItem = (key: string) => void this.map.delete(key);
}

let storage: MemoryStorage;
const mirrored = () => [...storage.map.keys()].filter((key) => key.startsWith("ev.cabinet.resource:"));

beforeEach(() => {
  storage = new MemoryStorage();
  vi.stubGlobal("window", { sessionStorage: storage });
  vi.stubGlobal("sessionStorage", storage);
  resetResourcesForTests();
});
afterEach(() => vi.unstubAllGlobals());

describe("the cache's owner", () => {
  it("should mirror a read under the user it belongs to, and only once they are known", async () => {
    const catalog = defineResource({ name: "catalog", fetch: async () => "for-a", persist: true });
    await catalog.read();
    expect(mirrored()).toEqual([]);
    adoptResources("a");
    expect(mirrored()).toEqual(["ev.cabinet.resource:a:catalog()"]);
  });

  it("should give the next user nothing of the previous one", async () => {
    const catalog = defineResource({ name: "catalog", fetch: async () => "for-a", persist: true });
    adoptResources("a");
    await catalog.read();
    storage.setItem("invest.fees.reauth-draft", "a's draft");
    adoptResources("b");
    expect(catalog.peek()).toBeUndefined();
    expect(mirrored()).toEqual([]);
    expect(storage.getItem("invest.fees.reauth-draft")).toBeNull();
  });

  it("should sweep what another user left in this tab before a reload", () => {
    storage.setItem("ev.cabinet.owner", "a");
    storage.setItem("ev.cabinet.resource:a:catalog", "{}");
    storage.setItem("unrelated", "kept");
    adoptResources("b");
    expect([...storage.map.entries()]).toEqual([
      ["unrelated", "kept"],
      ["ev.cabinet.owner", "b"],
    ]);
  });

  it("should drop an answer that was asked for before the clear", async () => {
    let answer: (value: string) => void = () => undefined;
    const catalog = defineResource({ name: "catalog", fetch: () => new Promise<string>((resolve) => (answer = resolve)), persist: true });
    adoptResources("a");
    const late = catalog.read();
    clearResources();
    adoptResources("b");
    answer("for-a");
    await expect(late).rejects.toThrow("catalog unavailable");
    expect(catalog.peek()).toBeUndefined();
    expect(mirrored()).toEqual([]);
  });
});
