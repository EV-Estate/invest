import { describe, expect, it } from "vitest";

import { PERMISSION, type Requirement } from "@/shared/config/route-permissions";
import type { SessionUser } from "@/shared/contracts/admin";
import type { SessionState } from "@/shared/lib/session-state";
import { screenFor, type Screen } from "@/views/shell/model/screen";

const user: SessionUser = { userId: "u1", email: "a@example.com", emailVerified: true, status: "active", role: "investor", isAdmin: false, roleIsBreakGlass: false };

const SESSIONS = {
  loading: { status: "loading" },
  guest: { status: "guest" },
  "active without permissions": { status: "active", user, permissions: [] },
  "active with the permission": { status: "active", user, permissions: [PERMISSION.valuationPost] },
  unavailable: { status: "unavailable" },
  forbidden: { status: "forbidden", user: { ...user, status: "disabled" } },
} satisfies Record<string, SessionState>;

const REQUIREMENTS = {
  nothing: null,
  "a session": { kind: "signedIn" },
  "a permission": { kind: "anyOf", permissions: [PERMISSION.allocationManage, PERMISSION.valuationPost] },
} satisfies Record<string, Requirement>;

type Row = [session: keyof typeof SESSIONS, needs: keyof typeof REQUIREMENTS, withCookie: Screen, withoutCookie: Screen];

// prettier-ignore
const TABLE: Row[] = [
  ["loading",                    "nothing",      "page",        "page"],
  ["loading",                    "a session",    "page",        "sign-in"],
  ["loading",                    "a permission", "page",        "sign-in"],
  ["guest",                      "nothing",      "page",        "page"],
  ["guest",                      "a session",    "sign-in",     "sign-in"],
  ["guest",                      "a permission", "sign-in",     "sign-in"],
  ["active without permissions", "nothing",      "page",        "page"],
  ["active without permissions", "a session",    "page",        "page"],
  ["active without permissions", "a permission", "forbidden",   "forbidden"],
  ["active with the permission", "nothing",      "page",        "page"],
  ["active with the permission", "a session",    "page",        "page"],
  ["active with the permission", "a permission", "page",        "page"],
  ["unavailable",                "nothing",      "page",        "page"],
  ["unavailable",                "a session",    "unavailable", "sign-in"],
  ["unavailable",                "a permission", "unavailable", "sign-in"],
  ["forbidden",                  "nothing",      "page",        "page"],
  ["forbidden",                  "a session",    "forbidden",   "forbidden"],
  ["forbidden",                  "a permission", "forbidden",   "forbidden"],
];

describe("screenFor", () => {
  it.each(TABLE)("should answer for a %s session on a page needing %s", (session, needs, withCookie, withoutCookie) => {
    expect(screenFor(REQUIREMENTS[needs], SESSIONS[session], true), "with a session cookie").toBe(withCookie);
    expect(screenFor(REQUIREMENTS[needs], SESSIONS[session], false), "without a session cookie").toBe(withoutCookie);
  });
});
