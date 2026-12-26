# invest-cabinet-backend

The invest cabinet's **BFF**: the only server the browser at
`invest.evinvest.ltd/cabinet` talks to. It signs people in as concierge's relying party
`invest`, keeps the session server-side, and forwards each request to invest-core over
gRPC with the user's access token. Only the buildings behind a fund come from another service,
analytics. It holds no money and no units.

Cut from banking's `cabinet/backend` at `9ffafce3` (the commit before this crate's first
change is the verbatim copy): the invest groups of routes, their DTOs and tests, the book
socket. What is not invest's — wallet, owners, consilium, KYC, platform, users — stayed in
banking or moves to concierge and the central admin (plan §6).

## Sign-in and session (S2-13)

| Step | Where | What |
| ---- | ----- | ---- |
| Login | `GET /cabinet/api/auth/login?return_to=/cabinet/…[&prompt=select_account]` | A state and a PKCE verifier are recorded in `cabinet.sign_ins` (by the state's hash); the state goes to the browser in an HttpOnly cookie; 302 to `https://evinvest.ltd/api/auth/authorize?client_id=invest&…`. Silent when the evinvest.ltd session exists, unless `prompt=select_account` asks for the account chooser (any other `prompt` is ignored). With `auth_error` nothing is started: 303 to `return_to` with that error. |
| Callback | `GET /cabinet/auth/callback?code&state` | The browser must hold the cookie of the URL's state (constant time) and its record must not be redeemed; then `ExchangeCode(code, verifier)`; a session row; the session and CSRF cookies; 303 to `return_to`. A failure is a 303 too, with `auth_error` (below); so is one that takes over 13 s (`unavailable`). |
| Requests | `/cabinet/api/*` | The session is read by the SHA-256 of its cookie; an access token within 30 s of expiry is rotated first (`RefreshClientToken`), one rotation per session across replicas (a lease on the row). A rotation is the server's own task: it is stored even when the request that began it is dropped, and a shutdown waits up to 12 s for it. A rotated pair the store fails to take is written again for 12 s. |
| Session | `GET /cabinet/api/auth/session` | The principal (`SessionInfo`, camelCase) or a guest — always 200 unless the answer is unknown (503). Rotates the tokens when they are about to lapse; `GetMe` through the same one-minute cache as the console. Leaves the browser's cookies alone, a guest's too: the answer may arrive after a new sign-in set its own. Only a live session without a usable CSRF cookie is given a new one. |
| Mutations | every other `POST` | CSRF + `Origin`; the user named in `x-ev-expected-user`, if any, is the session's; then `GetMe`, never from the cache. concierge silent for 4 s is a 503 and nothing is sent. |
| Cancellations | `book/orders/cancel`, `funds/redemptions/cancel` | As above without the `GetMe`: they work while concierge is down or the account is on hold, for as long as the session's access token lasts (its rotation needs concierge). invest-core admits a suspended caller to both. |
| Logout | `POST /cabinet/api/auth/logout` | CSRF + `Origin` + `x-ev-expected-user`, and no `GetMe`; the session row deleted, the cookies cleared. concierge's confirm page ends the evinvest.ltd session. |
| Confirm | `GET /cabinet/api/auth/reauth?return_to=/cabinet/…` | Only with a live session (`auth_error=session_ended` otherwise). The login's round trip with `max_age=0`, so concierge makes the person sign in again; the `cabinet.sign_ins` row names the session. The callback presents the code only from that session's browser, and keeps the token it brings back as the session's **proof** (`cabinet.reauth_proofs`, sealed like the session's tokens) when it is the session's user and its `auth_time` is fresh; the session's own tokens and cookies stay. 303 to `return_to`. A confirmation the person dismissed, or came back to too late, returns as `error=access_denied`: `auth_error=not_confirmed`, nothing kept. |

A session ends after 7 days without use and 30 days after the sign-in, whichever is first, and
never after the refresh token concierge issued (its own limits for a relying party are the
same). A rotation is what counts as use; the cabinet's session keeper causes one while a tab is
visible.

### `auth_error`

A sign-in or a confirmation that fails ends on a page of the cabinet, `return_to` or the root,
with one of these words. concierge's own error is not passed on.

| Code | When |
| ---- | ---- |
| `denied` | the sign-in was given up, or the account is not active |
| `invalid` | no such sign-in in this browser: expired, already used, started elsewhere, an incomplete link |
| `exchange` | concierge did not take the code |
| `no_access` | the account may not use the cabinet |
| `unavailable` | concierge cannot be reached |
| `bad_return` | `return_to` is not a page of the cabinet |
| `session_ended` | a confirmation for a session that has ended, or is not this browser's |
| `not_confirmed` | a confirmation dismissed or too late |
| `other_account` | a confirmation made with another account |
| `failed`, `internal` | anything else |

The login also passes on a word it is given in `auth_error` (`[a-z0-9_]`, up to 64), so concierge's
own can arrive too.

### Errors of the API

`{ "error": "<text>", "code": "<code>" }`, whichever layer refused. `error` is prose and may
change; `code` is the contract, listed in `error.rs` (`CODES`). A 409 is `conflict`,
`user_mismatch` (the page acts for another user than the one signed in now, and nothing was sent), or
`idempotency_conflict`. A refusal invest-core names in `x-invest-error-code` keeps that code; any other
gets the general one of its HTTP status.

### Who asks does not vote (D24(1))

A fee change the owners decide is proposed to them in the requester's name, and concierge
keeps the requester off the roster only with their own token from a sign-in confirmed in the
last 120 s. `POST /cabinet/api/admin/fees/policy` takes the session's proof (once: it is
deleted as it is read, and only after the body is valid) and forwards it to invest-core as
`x-ev-user-token`. Without one, invest-core refuses such a change before writing it, and the
BFF answers:

```http
HTTP/1.1 403 Forbidden
{"error":"reauth_required","code":"reauth_required"}
```

The cabinet then navigates to `auth/reauth?return_to=<the page>` and submits the change again
when the browser is back. The same answer comes when concierge did not take the proof (too old,
already used); the change is then closed `rejected`. A proof is usable for 100 s after the
sign-in (concierge's 120 s, less a margin for the way there), and ends with its session.

The callback is **`/cabinet/auth/callback`, without `/api`**: that is the redirect URI
concierge registered for the client (`runner/migrations/0031_scopes.up.sql`), and the
redirect URI must match byte for byte. The ingress (or the frontend's rewrites) must send
`/cabinet/auth/*` here, not to the Next app.

Cookies (`__Host-` prefixed and `Secure` in production, bare in dev):

| Cookie | HttpOnly | What |
| ------ | -------- | ---- |
| `invest_session` | yes | 256 random bits, hex. The database holds its hash and concierge's tokens sealed (ChaCha20-Poly1305 under HKDF-SHA256 of the cookie, `session/seal.rs`): a dump alone opens no session, and the tokens never reach the browser. `SameSite=Lax`; 30 days, the longest a session can last. When the session ends is its row's to say, and a cookie that outlives the row opens nothing. |
| `invest_csrf` | no | The double-submit token, echoed in `x-ev-csrf` on every mutation. 30 days, like the session's. |
| `invest_sign_in_<tag>` | yes | The state of a sign-in in flight, one cookie per sign-in (the tag is the start of the state's hash); ten minutes, cleared by its callback. At most 8: the earliest gives way. |

**The login, the confirmation and the callback must be rate-limited at the ingress** (devops
`ingress.rateLimitPathPrefixes`: `/cabinet/api/auth/login`, `/cabinet/api/auth/reauth`,
`/cabinet/auth/callback`).
The login is anonymous and writes a `cabinet.sign_ins` row; without a limit a flood fills
the table and drains the pool (`DB_MAX_CONNECTIONS`, 3 s acquire timeout). Expired
sign-ins are pruned when a session opens, not by the login.

The book socket closes with 4401 when its access token lapses or, checked on each
keepalive (25 s), when its session is gone; one session holds at most 4 sockets (429).

Every mutating route (and the book socket's handshake) also requires
`Origin == CABINET_PUBLIC_ORIGIN`; a request without `Origin` is refused.

The console gates (`/cabinet/api/admin/*`) read the caller's `invest:*` permissions from
concierge's `GetMe`: cached a minute per session for the reads, asked afresh for every
mutation. invest-core re-checks every act against its own projection. `SessionInfo.user.isAdmin` is `invest:allocation:manage` or
`invest:valuation:post`; `role` is `admin` with the first, `operator` with only the second,
`investor` otherwise.

## Routes

`/cabinet/api` + the frontend's `/api/*` path, in banking's shapes:

| Group | Routes | invest-core |
| ----- | ------ | ----------- |
| auth | `auth/login`, `auth/session`, `auth/logout`, `auth/reauth`; `/cabinet/auth/callback` | — (concierge) |
| catalog | `allocations`, `allocations/detail` | `AllocationsService` |
| account | `account`, `account/mandate` (POST) | `AccountService` |
| notifications | `notifications/settings`, `notifications/topics` (POST), `notifications/channels` (POST) | — (concierge, `ScopeInboxService`) |
| funds | `funds/nav`, `funds/nav/history`, `funds/positions`, `funds/property-exposure`, `funds/fee-policy`, `funds/accrued-fees`, `funds/redemptions`, `funds/redemptions/cancel`, `funds/subscriptions`, `funds/fees`, `funds/subscribe`, `funds/redeem` | `FundsService`, `FeesService` |
| book | `book`, `book/trades`, `book/candles`, `book/policy`, `book/orders` (GET, POST), `book/orders/cancel`, `book/orders/history`, `book/fills`, `book/ws` | `BookService` |
| console | `admin/allocations{,/register,/update,/state,/cap,/access,/backing,/holders,/treasury,/book,/issue,/retire,/grants,/grants/grant,/grants/revoke}`, `admin/fees/{policies,policy,policy/cancel,policy/acknowledge-notices,changes,shares,settle,assessments}`, `admin/valuation/{queue,post,settle,fail}`, `admin/revenue` | all four |
| health | `health/live` (the probe), `health` (deep: invest-core + Postgres) | `grpc.health.v1` |

Lists that grow page alike: `funds/subscriptions`, `funds/fees`, `funds/redemptions`,
`book/orders/history`, `book/fills`, `admin/valuation/queue` and `admin/fees/assessments` take
`?limit=` (absent or 0 = 100, at most 200) and `?cursor=` (the previous page's `next_cursor`, opaque)
and answer `next_cursor`, `null` on the last page.

`funds/subscribe` and `funds/redeem` require an `idempotency_key` in the body: a UUID the page makes for
one intent and sends again with every retry. invest-core answers a repeat with the record the key
already names (`contracts/proto/invest/v1/funds.proto`, RETRIES); the BFF refuses a missing or
malformed one (`invalid_idempotency_key`).

### The product accounts

A product spends only from the caller's account in its own scope in banking, never from `main` or from
another scope. Most products are of the scope `invest` and spend from the invest account; `service_arb`
is of `sa` and spends from the account there. The person moves money to an account on evinvest.ltd,
where the limits by KYC level are checked.

`GET account?service=<service>` answers the account that a purchase of the product draws on, and
`account_scope` names its scope. Without `service` it is the invest account. `mandate_state` `required`
means there is no mandate, and banking then tells no balance. `no_access` means banking lets invest read
no account in that scope, so the balance is unknown, not zero.

invest asks for a mandate in the scope `invest` only. `POST account/mandate` with an `idempotency_key`
answers `grant_url`, a page of evinvest.ltd where the person confirms the terms with a second factor;
read `GET account` again after it. Until the terms change the answer is the same page, whatever the key,
so a caller has one request at banking and not one per key. The shapes are in `dto.rs` (`Account`, `MandateRequest`). A purchase can then still be refused:
`insufficient_funds` (the account is short), `mandate_required`, `mandate_cap`, `user_frozen`,
`scope_frozen`, `scope_closed`, or `not_granted` (banking gives invest no access; an operator's to fix).

### Notification settings

`GET notifications/settings` is the Invest section of the settings screen: invest's topics, invest's own
channel switches (`channels`), and the account's switches, read-only. A caller who is not a member of
invest's scope in concierge gets `not_a_member`, not empty settings. The concierge client in
use has no switches per product yet, so `channels` is null and `POST notifications/channels` answers 501
`channels_unavailable`. `src/notifications.rs` (`ProductChannels`) is the one place to change then.

### The buildings behind a fund

`GET funds/property-exposure?service=<service>` answers what part of the caller's position stands
behind each building:

```json
{"service":"quy-nhon","items":[{"building_slug":"tms","name":"TMS Luxury Hotel & Residence","weight":"0.2500","value":"320.3125","as_of":"2026-12-24"}]}
```

`value` is the `value` of `funds/positions` times `weight`, rounded down at 18 decimal places. The
weights and the names come from the public API of analytics (`/api/analytics/public/allocations/{service}`
and `/api/analytics/public/buildings`). `items` is empty when the caller holds nothing of the fund or
the fund has no weights. A building that analytics does not list is left out and logged.

When analytics is down, slower than 2 s, not configured, or answers against the contract, the
answer is 503 with the code `exposure_unavailable`. A weight that is negative, above 1 or malformed
refuses the whole answer, and so do weights that add up to more than 1, more than 64 buildings in a
fund, a building listed twice, a slug outside `[a-z0-9-]{1,64}`, a name outside 1–200 bytes, and an
`as_of` that is not a calendar date. An answer of analytics is
kept in memory for 5 minutes and a failure for 15 seconds, per replica; nothing is retried.

Changed against banking: `admin/revenue` is the `fee` line of invest-core's
`ListAllocationTreasury`, the call behind `admin/allocations/treasury` (invest-core has no
`GetFundRevenue`), and its `claim` is the cash on `(invest, alloc:fee)` alone;
e-mails beside user ids (`grants[].email`, `notices_waived_by_email`, the redemption
queue's `email`) are always empty — an `invest` token opens concierge's `GetMe` and nothing
else; `funds/subscribe` answers the saga's `state` and `failure_reason`;
`admin/allocations/register` forwards an optional `scope`. `admin/fees/settle` requires an `idempotency_key` in the body (invest-core's retry contract). Not served:
`admin/valuation/override` and the consilium (owners' approval moves to concierge, S2-6).

## Run

```bash
nix run .#db                     # the shared Postgres + the `invest` database
nix run .#cabinet-backend        # :50072; migrates the `cabinet` schema on boot
```

The frontend's `CABINET_BACKEND_URL` is this server's origin (`http://127.0.0.1:50072`):
Next rewrites `/cabinet/api/:path*` and `/cabinet/auth/:path*` there with the path intact,
since every route here lives under `/cabinet`.

Tests (Postgres required; concierge and invest-core are fakes):

```bash
DATABASE_URL=postgres://postgres@127.0.0.1:5432/invest_test CI=true \
  nix develop -c cargo test -p invest-cabinet-backend
```

The suite provisions `<database>_cabinet` next to `DATABASE_URL`'s database and recreates
it on every run.

## Configuration

`.env.example` documents every variable; `invest-cabinet-backend --print-required-vars
[profile]` prints what a deployment must set.

| Variable | Default | |
| -------- | ------- | - |
| `CABINET_BACKEND_BIND` | `127.0.0.1:50072` | HTTP listener |
| `DATABASE_URL` | — | the `invest` database; the BFF owns the `cabinet` schema (needs `CREATE` on the database for the first boot) |
| `DB_MAX_CONNECTIONS` | `5` | |
| `INVEST_CORE_GRPC_ADDR` | — | `http://…:50071` |
| `CONCIERGE_GRPC_ADDR` | — | `http://…:55670` |
| `CONCIERGE_CLIENT_ID` | `invest` | |
| `CONCIERGE_CLIENT_SECRET` | — | secret; concierge's `RP_CLIENT_SECRET_INVEST` |
| `CONCIERGE_PUBLIC_ORIGIN` | `https://evinvest.ltd` | where the browser authorizes, and the only site a mandate's `grant_url` may be on (else `money_unavailable`) |
| `ANALYTICS_BASE_URL` | — | optional; the analytics service inside the cluster, `http://<host>:59079`. Plain http, no path. Unset ⇒ `funds/property-exposure` answers 503, logged once at boot |
| `CABINET_PUBLIC_ORIGIN` | — | `https://invest.evinvest.ltd`; the redirect URI's origin and the only accepted `Origin` |
| `AUTH_COOKIE_SECURE` | from the origin's scheme | `__Host-` + `Secure` cookies; must match the frontend's. `false` with an https origin exits 78 |
| `APP_ENV` | — | `development` / `production` |
| `SENTRY_DSN` | — | optional; unset ⇒ errors are not reported |

## Layout

| Module | Role |
| ------ | ---- |
| `config.rs` | the `ev::settings!` env surface — the deploy contract, pinned by tests |
| `session/` | sign-in state, sessions, rotation (`mod.rs`); their SQL (`store.rs`) |
| `concierge.rs` | the port to concierge (`ExchangeCode`, `RefreshClientToken`, `GetMe`); the adapter is `evconcierge_client` |
| `analytics.rs` | the reads from the analytics service: the weights and names of buildings, their checks, the cache |
| `state.rs` | `AppState` and `Grpc`, the typed calls into invest-core |
| `cookies.rs` | cookie names, `Set-Cookie` values, the request's cookies |
| `dto.rs` | browser-facing JSON (snake_case; 64-bit values as strings) |
| `error.rs` | gRPC status → HTTP status + `{ "error": …, "code": … }` |
| `routes/` | `auth`, `funds`, `book`, `book_ws` over `ws`, `admin`, `system` |
| `migrations/` | the `cabinet` schema; history in `cabinet._sqlx_migrations`, apart from invest-core's |
