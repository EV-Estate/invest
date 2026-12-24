// Which full-screen state stands in for a page, if any. Cosmetic in the sense the BFF is the
// boundary — but it is what keeps a guest's page from firing a request that could only answer 401.

import { meets, type Requirement } from "@/shared/config/route-permissions";
import type { SessionState } from "@/shared/lib/session-state";

export type Screen = "page" | "sign-in" | "forbidden" | "unavailable";

/**
 * `maybeSignedIn` is whether a session cookie came with the page. No cookie is a guest for
 * certain; a cookie may outlive its session, so it only picks what the page shows until the
 * BFF has answered. Requests wait for that answer, and a guest's are never sent.
 */
export function screenFor(requirement: Requirement, session: SessionState, maybeSignedIn: boolean): Screen {
  if (meets(requirement, session) || (session.status === "loading" && maybeSignedIn)) return "page";
  const unknown = session.status === "loading" || session.status === "unavailable";
  if (session.status === "guest" || (unknown && !maybeSignedIn)) return "sign-in";
  return unknown ? "unavailable" : "forbidden";
}
