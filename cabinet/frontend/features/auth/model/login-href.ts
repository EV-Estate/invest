import { rpLoginHref } from "@evinvest/concierge";

import { apiPath } from "@/shared/config/base-path";

/**
 * The BFF's login: concierge `authorize` → `code` → its callback, which mints the invest
 * session cookie. Silent once the evinvest.ltd session exists. `page` is where it ends,
 * on success and on failure; the BFF checks it again and keeps it on its own side.
 */
export const loginHref = (page: string): string => rpLoginHref(page, apiPath("/api/auth/login"));

/** The same login, with concierge's account chooser first. */
export const switchAccountHref = (page: string): string => `${loginHref(page)}&prompt=select_account`;
