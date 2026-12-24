// The money plane's refusals as they reach the browser: the hub's sentence with the
// `DomainError` Display prefix still on it — "validation failed: incorrect code — 4
// attempts remaining", "conflict: the owner roster changed…" (domain/src/error.rs). The BFF
// relays a client-safe status's message verbatim (cabinet/backend/src/error.rs), so the
// prefix is not something a screen can ask it to drop.

/** The `DomainError` variants whose Display the hub prefixes its own sentence with. */
const TRANSPORT_PREFIX = /^\s*(?:validation failed|conflict|precondition failed|forbidden):\s*/i;

/** The hub's sentence without the variant name in front of it, for the places that still
 *  show it verbatim. Prose that never carried one comes back untouched. */
export function stripTransportPrefix(message: string): string {
  return message.replace(TRANSPORT_PREFIX, "");
}
