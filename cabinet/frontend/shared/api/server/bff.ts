import "server-only";

import { cookies } from "next/headers";
import * as z from "zod/mini";

import { config } from "@/config";
import { apiPath } from "@/shared/config/base-path";
import { COOKIES, isSessionId } from "@/shared/config/cookies";

// Server-render reads from the BFF — the server half of `shared/lib/api-client.ts`.
//
// A server component calls this to put real figures into the first HTML instead of a
// skeleton. It forwards only the session cookie (the one credential the invest BFF reads;
// the BFF keeps the tokens behind it server-side) and never throws: any failure — no cookie, a
// 401, a timeout, a body of the wrong shape — is "no data", and the screen falls back to
// the browser read it has always made, which can still heal a session the server could
// not. A server read is an optimisation, never a new way for a screen to fail.

/** What a server read hands to a client resource as its `seed`. */
export interface ServerRead<T> {
  data: T;
  /** Epoch ms when the BFF answered — the resource's freshness clock starts here. */
  fetchedAt: number;
}

/** Long enough for a healthy BFF; short enough that a stuck one still lets the page settle. */
const READ_TIMEOUT_MS = 3_000;

/**
 * GET a BFF path (`/api/…`, as the browser clients spell it) with the caller's session
 * cookie. `CABINET_BACKEND_URL` is the bare origin and the BFF serves everything under
 * `/cabinet`, so the prefix is put on here as `next.config.ts` does for the browser.
 *
 * A body that does not match `answer` is no data. The browser read that follows meets the
 * same body and reports it.
 */
export async function bffRead<T>(path: `/api/${string}`, answer: z.ZodMiniType<T>): Promise<ServerRead<T> | null> {
  const session = (await cookies()).get(COOKIES.session)?.value;
  if (!isSessionId(session)) return null;
  try {
    const res = await fetch(`${config.backendUrl.replace(/\/+$/, "")}${apiPath(path)}`, {
      headers: { accept: "application/json", cookie: `${COOKIES.session}=${session}` },
      cache: "no-store",
      // The BFF answers its API itself; the session cookie follows no redirect.
      redirect: "error",
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = z.safeParse(answer, await res.json());
    return body.success ? { data: body.data, fetchedAt: Date.now() } : null;
  } catch {
    return null;
  }
}
