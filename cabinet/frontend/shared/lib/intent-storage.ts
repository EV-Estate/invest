// The money request without a verdict, kept across a reload. Without it the page would make a
// new key for the same request, and a repeat could move the money twice. In localStorage, so
// that a second tab knows of it too. A lost session or a sign-out leaves it here, since the
// same user may come back to the question; another user's sign-in removes it.

import * as z from "zod/mini";

import { type Intent, isExpired, type MoneyOperation } from "@/shared/lib/idempotency";
import { fromWire } from "@/shared/lib/money";

const INTENT_PREFIX = "ev.cabinet.intent:";

interface IntentScope {
  userId: string;
  operation: MoneyOperation;
  service: string;
}

const intentKey = ({ userId, operation, service }: IntentScope): string => `${INTENT_PREFIX}${userId}:${operation}:${service}`;

function intentStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // Blocked by the browser: the open form still holds its key.
    return null;
  }
}

const storedSchema = z.object({
  key: z.uuid(),
  operation: z.enum(["subscribe", "redeem"]),
  service: z.string(),
  amount: z.string().check(z.refine((raw) => fromWire(raw) !== null)),
  userId: z.string(),
  createdAt: z.number(),
});

function parseStored(raw: string): z.infer<typeof storedSchema> | null {
  try {
    const parsed = z.safeParse(storedSchema, JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** What the user asked of this product and got no verdict on. An expired entry is removed. */
export function findIntent({ userId, operation, service }: Omit<IntentScope, "userId"> & { userId: string | null }, now: number): Intent | null {
  const store = intentStorage();
  if (store === null || userId === null) return null;
  const at = intentKey({ userId, operation, service });
  const raw = store.getItem(at);
  if (raw === null) return null;
  const stored = parseStored(raw);
  if (stored === null || intentKey(stored) !== at || isExpired(stored, now)) {
    store.removeItem(at);
    return null;
  }
  return stored;
}

/** Replaces the user's previous intent for this operation and product: another amount is a new one. */
export function saveIntent(intent: Intent): void {
  const { userId } = intent;
  if (userId === null) return;
  try {
    intentStorage()?.setItem(intentKey({ ...intent, userId }), JSON.stringify(intent));
  } catch {
    // Quota: the open form still holds the key, and only a reload loses it.
  }
}

/** Removes this intent and no newer one: its answer can arrive after another was saved. */
export function dropIntent(intent: Intent): void {
  const store = intentStorage();
  const { userId } = intent;
  if (store === null || userId === null) return;
  const at = intentKey({ ...intent, userId });
  const raw = store.getItem(at);
  if (raw !== null && parseStored(raw)?.key === intent.key) store.removeItem(at);
}

/** This browser is `userId`'s from here on: removes what others left in it, and what is too old
 *  for a page to offer. */
export function claimIntents(userId: string, now: number = Date.now()): void {
  const store = intentStorage();
  if (store === null) return;
  for (const at of Array.from({ length: store.length }, (_, index) => store.key(index))) {
    if (at === null || !at.startsWith(INTENT_PREFIX)) continue;
    const stored = parseStored(store.getItem(at) ?? "");
    if (stored === null || stored.userId !== userId || isExpired(stored, now)) store.removeItem(at);
  }
}

/** Calls `listener` when another tab saves or removes an intent. */
export function onIntentsChanged(listener: () => void): () => void {
  const changed = ({ key }: StorageEvent) => {
    // `null`: the other tab cleared the whole storage.
    if (key === null || key.startsWith(INTENT_PREFIX)) listener();
  };
  window.addEventListener("storage", changed);
  return () => window.removeEventListener("storage", changed);
}
