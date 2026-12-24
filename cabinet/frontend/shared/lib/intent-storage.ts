// The money request without a verdict, kept across a reload. Without it the page would make a
// new key for the same request, and a repeat could move the money twice. In sessionStorage:
// it is this tab's, and `owned-storage` sweeps it when the user changes.

import * as z from "zod/mini";

import { type Intent, isExpired, type MoneyOperation } from "@/shared/lib/idempotency";
import { fromWire } from "@/shared/lib/money";
import { ownedIntentKey, ownedStorage } from "@/shared/lib/owned-storage";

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
export function findIntent(scope: { userId: string | null; operation: MoneyOperation; service: string }, now: number): Intent | null {
  const store = ownedStorage();
  if (store === null || scope.userId === null) return null;
  const at = ownedIntentKey(scope.userId, scope.operation);
  const raw = store.getItem(at);
  if (raw === null) return null;
  const stored = parseStored(raw);
  if (stored === null || stored.userId !== scope.userId || stored.operation !== scope.operation || isExpired(stored, now)) {
    store.removeItem(at);
    return null;
  }
  return stored.service === scope.service ? stored : null;
}

/** Replaces the user's previous intent of this operation: another amount or product is a new one. */
export function saveIntent(intent: Intent): void {
  if (intent.userId === null) return;
  try {
    ownedStorage()?.setItem(ownedIntentKey(intent.userId, intent.operation), JSON.stringify(intent));
  } catch {
    // Quota: the open form still holds the key, and only a reload loses it.
  }
}

/** Removes this intent and no newer one: its answer can arrive after another was saved. */
export function dropIntent(intent: Intent): void {
  const store = ownedStorage();
  if (store === null || intent.userId === null) return;
  const at = ownedIntentKey(intent.userId, intent.operation);
  const raw = store.getItem(at);
  if (raw !== null && parseStored(raw)?.key === intent.key) store.removeItem(at);
}
