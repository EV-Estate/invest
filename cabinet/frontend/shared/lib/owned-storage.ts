"use client";

// The sessionStorage entries that belong to one signed-in user, and the marker that says
// whose they are. sessionStorage outlives a sign-out in the same tab, so the entries carry
// their owner in the key and are swept when the owner changes.

export const RESOURCE_PREFIX = "ev.cabinet.resource:";

const INTENT_PREFIX = "ev.cabinet.intent:";

// `invest.fees.`: the fee form's draft across a re-authentication (views/admin/fees/model/reauth-draft.ts).
const OWNED_PREFIXES: readonly string[] = [RESOURCE_PREFIX, INTENT_PREFIX, "invest.fees."];

/** Holds the user id alone: not a credential, and gone with the tab. */
const OWNER_KEY = "ev.cabinet.owner";

/** The key a cached read is mirrored under: the same read by two users is two entries. */
export const ownedResourceKey = (userId: string, key: string): string => `${RESOURCE_PREFIX}${userId}:${key}`;

/** Where a user's money request without a verdict waits, one per operation (`./intent-storage.ts`). */
export const ownedIntentKey = (userId: string, operation: string): string => `${INTENT_PREFIX}${userId}:${operation}`;

export function ownedStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    // Blocked by the browser: nothing was stored, so nothing has to be swept.
    return null;
  }
}

/** Remove everything a user left in this tab. */
export function sweepOwnedStorage(): void {
  const store = ownedStorage();
  if (!store) return;
  for (const key of Array.from({ length: store.length }, (_, index) => store.key(index))) {
    if (key !== null && (key === OWNER_KEY || OWNED_PREFIXES.some((prefix) => key.startsWith(prefix)))) store.removeItem(key);
  }
}

/** Claim this tab's storage for `userId`, sweeping what another user left behind. */
export function claimOwnedStorage(userId: string): void {
  const store = ownedStorage();
  if (!store) return;
  const owner = store.getItem(OWNER_KEY);
  if (owner === userId) return;
  if (owner !== null) sweepOwnedStorage();
  try {
    store.setItem(OWNER_KEY, userId);
  } catch {
    // Quota: without the marker the entries still carry their owner in the key.
  }
}
