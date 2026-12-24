"use client";

import { platformSignOutHref } from "@evinvest/concierge";

import { BASE_PATH, apiPath } from "@/shared/config/base-path";
import { csrfHeader } from "@/shared/lib/csrf-client";
import { clearResources } from "@/shared/lib/resource";
import { expireSession } from "@/shared/lib/session";

/**
 * Ends the invest RP session, then sends the browser to concierge's confirm page, which
 * ends the evinvest.ltd session too — without that the silent RP login would sign the next
 * person at this browser straight back in. Every way out (the chip, its fallback, the
 * account page) comes here.
 *
 * The navigation is ours, not the element wrapper's (`platformSignOut={false}`): the wrapper
 * returns to the host's `/`, which is the landing on this host, while concierge takes a
 * `return_to` only when its path is byte for byte one of the `invest` scope's
 * `return_paths` — `/cabinet` is.
 *
 * The account element itself navigates to the confirm page right after its `signout` event,
 * so the page may unload before this POST returns; `keepalive` lets the request finish anyway.
 */
export async function signOut(): Promise<void> {
  clearResources();
  await fetch(apiPath("/api/auth/logout"), { method: "POST", headers: csrfHeader(), keepalive: true }).catch(() => undefined);
  // After the POST, not before: the other tabs ask the BFF as soon as they hear of it.
  expireSession();
  window.location.assign(platformSignOutHref(`${window.location.origin}${BASE_PATH}`));
}
