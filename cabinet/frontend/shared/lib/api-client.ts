"use client";

// The one browser→BFF JSON transport. Every entity client goes through it, so session
// handling and error wording live HERE instead of in six copies of `fetch`-and-throw.
//
// Why it does more than fetch: the tokens behind the session lapse on a short TTL while
// the page still looks signed in (see `shared/lib/session.ts`). Left alone, a tab that idled
// past that TTL renders fine and then fails every call with a bare `unauthenticated` —
// which is what the user saw, and why "click around a few times or reload" appeared to
// fix it. Two layers close that:
//
//   · pre-flight — a request issued after the session went unconfirmed for STALE_MS
//     refreshes the session FIRST (coalesced with the session fetch the shell chrome is
//     already making), so coming back to an idle tab never produces a 401 at all;
//   · heal — a 401 that slips through anyway (a token lapsed mid-page, or a request
//     raced the pre-flight) refreshes the session and replays the request ONCE. Replaying
//     is safe for mutations too: a 401 is only ever an auth verdict, raised by the BFF's
//     gate before any upstream call (see backend/src/routes) or by the owning plane's own
//     gate before it applies anything — never by a request that half-executed. It is
//     replayed for the SAME user only: another tab may have switched the account meanwhile,
//     and one person's order must not be sent in another's name.
//
// What the tab remembers cannot prove whose cookie the browser will attach: another tab may
// have signed someone else in unheard. So every request also checks that the session cookie
// is still the one the known user was read with (`sessionCookieMoved`), and a mutation takes
// its CSRF header right after that check — the BFF refuses the pair if the cookie moves later.
//
// This is also the one place a 401 is handled. One that survives the heal ends the session
// for the whole page (`expireSession`): the provider goes to guest once, however many
// requests failed, and clears the caches; the request itself throws SessionExpiredError. A
// known guest's requests are not sent at all — every BFF read needs a session. When the
// session endpoint cannot answer, the 401 stays an ordinary failure: the tokens may only
// have lapsed, and a blip must not sign anyone out.

import type { Translate } from "@evinvest/i18n";
import * as z from "zod/mini";

import { apiPath } from "@/shared/config/base-path";
import { parseApiError, type ApiErrorCode } from "@/shared/contracts";
import { csrfHeader, expectedUserHeader } from "@/shared/lib/csrf-client";
import { replaying } from "@/shared/lib/replay";
import { reportMismatch } from "@/shared/lib/report-mismatch";
import { currentSession, currentUserId, expireSession, refreshIfStale, refreshSession, sessionCookieMoved, sessionGeneration, verifySession } from "@/shared/lib/session";
import { wordFor } from "@/shared/lib/wire-words";

/** The session is provably gone — offer sign-in, not a retry. */
export class SessionExpiredError extends Error {
  readonly status = 401;
  readonly code = "err.sessionExpired" satisfies ErrorCode;
  constructor() {
    super("Your session has ended. Sign in again to continue.");
    this.name = "SessionExpiredError";
  }
}

/** Somebody else is signed in to this browser now, so the page no longer acts for its user. */
export class SessionChangedError extends Error {
  readonly status = 409;
  readonly code = "err.sessionChanged" satisfies ErrorCode;
  constructor() {
    super("Another account is signed in now. Check which account you are in, then try again.");
    this.name = "SessionChangedError";
  }
}

/**
 * A failed BFF call, carrying the HTTP status for callers that branch on it.
 *
 * `code` is a catalogue key, not prose — this module runs in the fetch layer,
 * far below any component that could hold a translator, so it names the message
 * and leaves the wording to the render boundary (see {@link errorMessage}).
 * `message` stays populated with the English text so a `console.error`, a Sentry
 * breadcrumb, or a caller that never learned about `code` still reads sensibly.
 *
 * A `code` of `null` means the BFF's own code covers many refusals (`bad_request`,
 * `conflict`, …) and only its prose tells them apart. That text is already client-safe (see
 * backend/src/error.rs), so it passes through in the language the backend chose.
 */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: ErrorCode | null = null,
    /** The parsed error body, as it arrived. `{}` when it was absent or not JSON. */
    readonly body: unknown = {},
    /** The BFF's own word for the failure, for a caller that has to act on it. */
    readonly apiCode: ApiErrorCode | null = null,
  ) {
    super(message);
    this.name = "RequestError";
  }
}

/**
 * The one place an error becomes words a reader sees.
 *
 * Views render this rather than `error.message`: the message was fixed in English
 * when the request failed, whereas the key can still be resolved in the reader's
 * locale at paint time. Anything that is not one of our errors — a thrown string,
 * a bug — degrades to the generic key rather than leaking a stack trace into the UI.
 */
export function errorMessage(error: unknown, t: Translate): string {
  if (error instanceof SessionExpiredError || error instanceof SessionChangedError) return errorWords(t)[error.code];
  // `wordFor`, not a bare index: `code` is typed, but any caller can cast into the
  // constructor, and an unknown code must still say its English message, never `undefined`.
  if (error instanceof RequestError) return (error.code && wordFor(errorWords(t), error.code)) || error.message;
  return t("err.requestFailed", "Something went wrong on our side. Please try again.");
}

/**
 * Every code a {@link RequestError} may carry. Closed, so each one is a literal `t()` the
 * catalogue extractor can read — a code minted outside this list is a type error, not a
 * raw key on screen.
 */
export type ErrorCode =
  | "err.accessRequired"
  | "err.accountPending"
  | "err.accountSuspended"
  | "err.accountUnavailable"
  | "err.belowMinimum"
  | "err.capacityExceeded"
  | "err.channelsUnavailable"
  | "err.csrf"
  | "err.forbidden"
  | "err.fundServiceRequired"
  | "err.idempotencyConflict"
  | "err.insufficientFundCash"
  | "err.insufficientFunds"
  | "err.insufficientUnits"
  | "err.invalidCursor"
  | "err.invalidIdempotencyKey"
  | "err.mandateCap"
  | "err.mandateRequired"
  | "err.mandateUnavailable"
  | "err.moneyRefused"
  | "err.moneyUnavailable"
  | "err.network"
  | "err.notFound"
  | "err.notAMember"
  | "err.notGranted"
  | "err.notificationsUnavailable"
  | "err.notRedeemable"
  | "err.productClosed"
  | "err.rateLimited"
  | "err.reauthRequired"
  | "err.requestFailed"
  | "err.requiredTopic"
  | "err.scopeClosed"
  | "err.scopeFrozen"
  | "err.serverUnavailable"
  | "err.sessionChanged"
  | "err.sessionExpired"
  | "err.staleNav"
  | "err.unauthenticated"
  | "err.unknownChannel"
  | "err.unknownTopic"
  | "err.unreadable"
  | "err.userFrozen"
  | "err.valuationCooldown";

const errorWords = (t: Translate): Record<ErrorCode, string> => ({
  "err.accessRequired": t("err.accessRequired", "You can view this product, but you can't invest in it."),
  "err.accountPending": t("err.accountPending", "Your account hasn't reached invest yet. Try again in a few minutes."),
  "err.accountSuspended": t("err.accountSuspended", "Your account is suspended. Please contact support."),
  "err.accountUnavailable": t("err.accountUnavailable", "We couldn't read this account. Your money is not affected. Please try again."),
  "err.belowMinimum": t("err.belowMinimum", "This amount is too small. Enter a larger one."),
  "err.capacityExceeded": t("err.capacityExceeded", "This product doesn't have enough units left for that amount."),
  "err.channelsUnavailable": t("err.channelsUnavailable", "Invest has no channel settings of its own yet."),
  "err.csrf": t("err.csrf", "This page went stale. Reload it and try again."),
  "err.forbidden": t("err.forbidden", "You don't have access to this."),
  "err.fundServiceRequired": t("err.fundServiceRequired", "Select a fund to continue."),
  "err.idempotencyConflict": t("err.idempotencyConflict", "This request was already sent with a different amount. Check your holdings before you try again."),
  "err.insufficientFundCash": t("err.insufficientFundCash", "The fund can't cover this redemption right now."),
  "err.insufficientFunds": t("err.insufficientFunds", "There isn't enough money for this on the account that pays for this product."),
  "err.insufficientUnits": t("err.insufficientUnits", "You don't have that many free units. Units in sell orders and pending redemptions aren't free."),
  "err.invalidCursor": t("err.invalidCursor", "This list has changed. Load it again from the start."),
  "err.invalidIdempotencyKey": t("err.invalidIdempotencyKey", "We couldn't identify this request, so we didn't act on it. Reload the page and try again."),
  "err.mandateCap": t("err.mandateCap", "This amount is above a limit of the permission you gave invest. Enter a smaller amount, or wait until less of the limit is in use."),
  "err.mandateRequired": t("err.mandateRequired", "Invest doesn't have your permission to use the account that pays for this product. Grant it, then try again."),
  "err.mandateUnavailable": t("err.mandateUnavailable", "Invest can't ask for your permission yet, so you can't buy units for now. Your money is not affected."),
  "err.moneyRefused": t("err.moneyRefused", "Your wallet refused this payment."),
  "err.moneyUnavailable": t("err.moneyUnavailable", "Your wallet didn't answer, so we closed this request. If the amount is on hold in your wallet, it is released within an hour. You can try again."),
  "err.network": t("err.network", "Can't reach the server. Check your connection and try again."),
  "err.notFound": t("err.notFound", "Not found."),
  "err.notAMember": t("err.notAMember", "Your EV account isn't a member of invest yet, so it has no invest notifications to set."),
  "err.notGranted": t("err.notGranted", "Invest can't work with this account right now. This is a problem on our side, and you can't fix it from here. Please contact support."),
  "err.notificationsUnavailable": t("err.notificationsUnavailable", "The notification settings didn't answer. Check what is switched on before you try again."),
  "err.notRedeemable": t("err.notRedeemable", "These units can't be redeemed for cash. You can sell them on the order book."),
  "err.productClosed": t("err.productClosed", "This product isn't open for this right now."),
  "err.rateLimited": t("err.rateLimited", "Too many requests — give it a moment and try again."),
  "err.reauthRequired": t("err.reauthRequired", "Confirm it's you by signing in again, then repeat this."),
  "err.requestFailed": t("err.requestFailed", "Something went wrong on our side. Please try again."),
  "err.requiredTopic": t("err.requiredTopic", "This notice can't be switched off."),
  "err.scopeClosed": t("err.scopeClosed", "This section is closed and takes no new payments."),
  "err.scopeFrozen": t("err.scopeFrozen", "Payments to invest are paused right now. Please try again later."),
  "err.serverUnavailable": t("err.serverUnavailable", "The service is temporarily unavailable. Please try again."),
  "err.sessionChanged": t("err.sessionChanged", "Another account is signed in now. Check which account you are in, then try again."),
  "err.sessionExpired": t("err.sessionExpired", "Your session has ended. Sign in again to continue."),
  "err.staleNav": t("err.staleNav", "The price changed or is more than 24 hours old, so we closed this request. Check the current price and confirm again."),
  "err.unauthenticated": t("err.unauthenticated", "We couldn't confirm your session. Reload the page or sign in again."),
  "err.unknownChannel": t("err.unknownChannel", "Invest no longer sends notices this way. Reload the page."),
  "err.unknownTopic": t("err.unknownTopic", "Invest no longer sends these notices. Reload the page."),
  "err.unreadable": t("err.unreadable", "We couldn't read the server's answer, so we don't show it. Please try again."),
  "err.userFrozen": t("err.userFrozen", "Your wallet is frozen. Please contact support."),
  "err.valuationCooldown": t("err.valuationCooldown", "You posted a valuation in the last 7 days, so you can't redeem yet."),
});

type Method = "GET" | "POST" | "PATCH" | "DELETE";

interface JsonRequest {
  method?: Method;
  body?: unknown;
}

/**
 * The BFF's word for a failure → what the reader is told. A code that is not here covers many
 * different refusals, and the BFF's own sentence says which one it is.
 */
const KEYED: Partial<Record<ApiErrorCode, ErrorCode>> = {
  access_required: "err.accessRequired",
  account_pending: "err.accountPending",
  account_suspended: "err.accountSuspended",
  below_minimum: "err.belowMinimum",
  capacity_exceeded: "err.capacityExceeded",
  channels_unavailable: "err.channelsUnavailable",
  csrf: "err.csrf",
  idempotency_conflict: "err.idempotencyConflict",
  insufficient_fund_cash: "err.insufficientFundCash",
  insufficient_funds: "err.insufficientFunds",
  insufficient_units: "err.insufficientUnits",
  internal: "err.serverUnavailable",
  invalid_cursor: "err.invalidCursor",
  invalid_idempotency_key: "err.invalidIdempotencyKey",
  mandate_cap: "err.mandateCap",
  mandate_required: "err.mandateRequired",
  mandate_unavailable: "err.mandateUnavailable",
  method_not_allowed: "err.requestFailed",
  money_refused: "err.moneyRefused",
  money_unavailable: "err.moneyUnavailable",
  not_found: "err.notFound",
  not_a_member: "err.notAMember",
  not_granted: "err.notGranted",
  not_redeemable: "err.notRedeemable",
  notifications_unavailable: "err.notificationsUnavailable",
  payload_too_large: "err.requestFailed",
  product_closed: "err.productClosed",
  rate_limited: "err.rateLimited",
  reauth_required: "err.reauthRequired",
  required_topic: "err.requiredTopic",
  scope_closed: "err.scopeClosed",
  scope_frozen: "err.scopeFrozen",
  session_unavailable: "err.serverUnavailable",
  stale_nav: "err.staleNav",
  timeout: "err.serverUnavailable",
  too_many_feeds: "err.rateLimited",
  unauthenticated: "err.unauthenticated",
  unavailable: "err.serverUnavailable",
  unknown_channel: "err.unknownChannel",
  unknown_topic: "err.unknownTopic",
  upstream_failed: "err.serverUnavailable",
  user_frozen: "err.userFrozen",
  valuation_cooldown: "err.valuationCooldown",
};

const SERVER_UNAVAILABLE_MESSAGE = "The service is temporarily unavailable. Please try again.";

// Fallbacks when the response carries no `{ error }` body at all.
function statusMessage(status: number): { code: ErrorCode; en: string } {
  if (status === 403) return { code: "err.forbidden", en: "You don't have access to this." };
  if (status === 404) return { code: "err.notFound", en: "Not found." };
  if (status === 429)
    return { code: "err.rateLimited", en: "Too many requests — give it a moment and try again." };
  if (status >= 500) return { code: "err.serverUnavailable", en: SERVER_UNAVAILABLE_MESSAGE };
  return { code: "err.requestFailed", en: `Request failed (${status}).` };
}

/** The text for a `failure_reason`, which borrows the codes' words but knows more of them: `null`
 *  for one without a text here, and the caller says that it failed in general terms. */
export function refusalText(reason: string, t: Translate): string | null {
  const code = parseApiError({ code: reason }).code;
  const keyed = code === null ? undefined : KEYED[code];
  return keyed ? errorWords(t)[keyed] : null;
}

/** What an answer has to look like, and the type it is from here on. */
export type Answer<T> = z.ZodMiniType<T>;

export async function requestJson<T>(path: `/${string}`, answer: Answer<T>, req: JsonRequest = {}): Promise<T> {
  const { method = "GET", body } = req;
  const url = apiPath(path);
  const request = (): RequestInit => ({
    method,
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(method === "GET" ? {} : { ...csrfHeader(), ...expectedUserHeader(sender) }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  // Pre-flight: rotate a cookie that is old enough to be at risk before spending the
  // request on it. Cheap — single-flight with every other session reader on the page.
  const caller = currentUserId();
  await refreshIfStale();
  await holdSession(caller);
  const sender = currentUserId();
  const generation = sessionGeneration();

  // A rollout blip (502/503/504, dropped connection) is retried for reads only — a
  // mutation that half-executed must not run twice; the why lives in `./replay.ts`.
  const replayable = method === "GET";
  let res = await replaying(() => send(url, request()), replayable);
  if (res.status === 401) {
    // Heal: if the BFF already answered while this request was in flight, the replay
    // just uses the cookie that answer re-set; otherwise refresh first.
    if (sessionGeneration() === generation) await refreshSession();
    await holdSession(sender);
    res = await replaying(() => send(url, request()), replayable);
    if (res.status === 401 && sessionGeneration() !== generation) {
      assertStill(sender);
      // A cookie that moved during the replay is a newer session, and not the one refused.
      if (!sessionCookieMoved()) expireSession();
      throw new SessionExpiredError();
    }
  }
  const data: unknown = await res.json().catch(() => ({}));
  const failure = res.ok ? null : parseApiError(data);
  if (failure?.code === "user_mismatch") {
    // The BFF has sent nothing on. What this page knows of the session is wrong, so it stops
    // showing it until the BFF has said whose the session is.
    verifySession();
    await refreshSession();
    throw new SessionChangedError();
  }
  // An answer that outlived its user reaches no screen and no cache. A read has no CSRF pair
  // to bind it to a session, so its cookie is checked again too.
  if (method === "GET") await holdSession(sender);
  else assertStill(sender);

  if (failure) {
    const { error, code } = failure;
    const keyed = code === null ? undefined : KEYED[code];
    if (keyed) throw new RequestError(error ?? keyed, res.status, keyed, data, code);
    // A code newer than this build: its prose stays in the logs, and the reader gets our words.
    if (error && code !== null) throw new RequestError(error, res.status, null, data, code);
    const byStatus = statusMessage(res.status);
    throw new RequestError(error || byStatus.en, res.status, byStatus.code, data, code);
  }
  const parsed = z.safeParse(answer, data);
  if (parsed.success) return parsed.data;
  reportMismatch(`${method} ${path}`, parsed.error.issues);
  throw new RequestError(`unreadable answer: ${path}`, res.status, "err.unreadable");
}

/**
 * Go on only as `userId`, with the session cookie that user was read with. A moved cookie is
 * read once more, and again when that joined a read which had started before it moved.
 */
async function holdSession(userId: string | null): Promise<void> {
  if (sessionCookieMoved()) await refreshSession();
  if (sessionCookieMoved()) await refreshSession();
  // Nobody can say whose cookie it is.
  if (sessionCookieMoved()) throw new RequestError(SERVER_UNAVAILABLE_MESSAGE, 503, "err.serverUnavailable", {}, "session_unavailable");
  assertStill(userId);
}

/** Refuse to go on for a guest, or for anyone but the user the request was made by. */
function assertStill(userId: string | null): void {
  const current = currentUserId();
  if (currentSession().status === "guest" || (userId !== null && current === null)) throw new SessionExpiredError();
  if (userId !== null && current !== userId) throw new SessionChangedError();
}

/** Network-level failure → the same friendly surface as an error response. */
async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new RequestError(
      "Can't reach the server. Check your connection and try again.",
      0,
      "err.network",
    );
  }
}

export const getJson = <T>(path: `/${string}`, answer: Answer<T>): Promise<T> => requestJson(path, answer);

export const postJson = <T>(path: `/${string}`, body: unknown, answer: Answer<T>): Promise<T> => requestJson(path, answer, { method: "POST", body });
