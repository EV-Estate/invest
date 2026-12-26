// A stand-in for the invest BFF: just enough JSON for the smoke spec, no Rust stack.
// The session cookie's first character is the user, "a" to "f", "1" to "3"; any other is a session that has
// ended, whose cookies stay in the browser. That caller, like one without a cookie, is a guest,
// and a data route answers them 401, as the BFF does. The login needs no provider: it signs
// "a" in and goes back, or "b" after the account chooser; with an auth_error it only goes back. An unknown route answers 404 and is logged as MISS.
// "a" and "b" own nothing; "c" to "f" hold units of one product. "d"'s positions never load,
// "e"'s NAV and redemptions never load, "f"'s NAV is stale, and "3"'s fund catalog never loads. "1" is an admin with both console
// permissions, and "2" is a suspended seat.
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 50972);

const userId = (id) => `00000000-0000-4000-8000-00000000000${id}`;
const investor = (id) => ({
  authenticated: true,
  permissions: [],
  user: { userId: userId(id), email: `${id}@example.com`, emailVerified: true, status: "active", role: "investor", isAdmin: false, roleIsBreakGlass: false },
});
const guest = { authenticated: false, permissions: [] };
const sessionOf = (id) => {
  const session = investor(id);
  if (id === "1") return { ...session, permissions: ["invest:allocation:manage", "invest:valuation:post"], user: { ...session.user, isAdmin: true } };
  if (id === "2") return { ...session, user: { ...session.user, status: "disabled" } };
  return session;
};

const routes = {
  "GET /cabinet/api/allocations": { allocations: [] },
  "GET /cabinet/api/funds/positions": { positions: [] },
  "GET /cabinet/api/funds/fees": { assessments: [], next_cursor: null },
};

const SERVICE = "quy-nhon";
const allocation = { service: SERVICE, title: "Quy Nhon", summary: "A house by the sea.", icon: "real_estate", state: "open", access: "invest", caller_access: "invest", backing: "cash", unit_cap: "1000000", created_at: "1760000000", updated_at: "1760000000" };
const holderRoutes = {
  "GET /cabinet/api/allocations": { allocations: [allocation] },
  "GET /cabinet/api/allocations/detail": allocation,
  "GET /cabinet/api/funds/positions": {
    positions: [{ service: SERVICE, units: "100", units_free: "35", units_in_orders: "90", nav: "10.25", value: "1281.25", cost_basis: "1250", pnl: "31.25", nav_as_of: "1790000000" }],
  },
  "GET /cabinet/api/funds/nav": { service: SERVICE, nav: "10.25", aum: "102500", units_outstanding: "10000", posted_at: "1790000000", stale: false, unit_cap: "1000000", remaining_capacity: "990000" },
  "GET /cabinet/api/funds/property-exposure": { service: SERVICE, items: [{ building_slug: "tms", name: "TMS Luxury Hotel & Residence", weight: "0.2500", value: "320.3125", as_of: "2026-12-24" }] },
  "GET /cabinet/api/funds/nav/history": { allocation: SERVICE, marks: [], participation: [], truncated: false },
  "GET /cabinet/api/funds/fee-policy": { service: SERVICE, configured: false, management_bps: 0, performance_bps: 0, hurdle_bps: 0, basis: "", crystallization: "", updated_at: "0", version: 0, effective_from: "0", pending: null },
  "GET /cabinet/api/funds/accrued-fees": { service: SERVICE, configured: false, management: "0", performance: "0", debt: "0", total: "0", high_water_mark: "0" },
  "GET /cabinet/api/book/policy": { service: SERVICE, book_open: false, taker_fee_bps: 0, price_tick: "0", lot_size: "0", market_slippage_bps: 0, allow_unbacked_trading: false, updated_at: "0" },
};

const UNAVAILABLE = new Set(["d GET /cabinet/api/funds/positions", "e GET /cabinet/api/funds/nav", "e GET /cabinet/api/funds/redemptions", "3 GET /cabinet/api/allocations"]);
const staleRoutes = { ...holderRoutes, "GET /cabinet/api/funds/nav": { ...holderRoutes["GET /cabinet/api/funds/nav"], stale: true } };
const adminRoutes = {
  ...holderRoutes,
  "GET /cabinet/api/admin/allocations": { allocations: [] },
  "GET /cabinet/api/admin/valuation/queue": { items: [], next_cursor: null },
};
const routesOf = { c: holderRoutes, d: holderRoutes, e: holderRoutes, f: staleRoutes, 1: adminRoutes, 3: holderRoutes };

// One record per key, as the BFF keeps it; every other body rule is left to the BFF's own tests.
const subscriptions = new Map();
const redemptions = new Map();
function recordOnce(records, { service, amount, idempotency_key: key }, make) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key ?? "")) return [400, { error: "bad key", code: "invalid_idempotency_key" }];
  const known = records.get(key);
  if (known && (known.service !== service || known.amount !== amount)) return [409, { error: "key reused", code: "idempotency_conflict" }];
  const record = known?.record ?? { id: key, service, ...make(amount), failure_reason: "" };
  records.set(key, { service, amount, record });
  return [200, record];
}
const subscribe = (body) => recordOnce(subscriptions, body, (cash) => ({ cash, nav: "10.25", units: "1", state: "reserved", created_at: "1790000000" }));
const redeem = (body) => recordOnce(redemptions, { ...body, amount: body.units }, (units) => ({ units, nav: "", cash: "", state: "queued" }));
const recorded = (records) => [...records.values()].map(({ record }) => record);

// The account that pays for a product and invest's notification settings. The session letter says
// who the caller is; two more cookies, set by the spec, say what banking and concierge answer:
//   stub_account: "" (active), "low" (50 USDT available), "required", "incomplete", "no-terms",
//                 "no-access", "unavailable", "foreign-grant" (required, with a page of another site),
//                 "capped" (active, and a purchase above 10 is over the permission's limit)
//   stub_notify:  "" (topics, no channels), "channels", "not-member", "closed"
//   stub_run:     keeps one spec's notification changes apart from another's
// A purchase of `service_arb` draws on the `sa` account, every other on the invest one.
const SA_SERVICE = "service_arb";
const terms = { operations: ["reserve", "book_fill"], cap_per_op: "1000", cap_24h: "5000", cap_outstanding: "5000", cap_book_fill_24h: "3000" };
const mandate = { id: "m-1", operations: ["reserve", "book_fill"], cap_per_op: "1000000", cap_24h: "5000000", cap_outstanding: "5000000", used_24h: "30", outstanding: "30", expires_at: null };
function accountOf(scenario, service) {
  const own = service !== SA_SERVICE;
  const account_scope = own ? "invest" : "sa";
  // Outside invest there is nothing to ask for.
  const asked = own && scenario !== "no-terms" ? terms : null;
  const without = (mandate_state) => ({ account_scope, mandate_state, balance: null, mandate: null, terms: asked });
  if (scenario === "no-access" && !own) return { ...without("no_access"), terms: null };
  if (["required", "no-terms", "foreign-grant"].includes(scenario)) return without("required");
  return {
    account_scope,
    mandate_state: scenario === "incomplete" ? "incomplete" : "active",
    balance: { available: scenario === "low" ? "50" : own ? "100000000" : "7", held: "30" },
    mandate,
    terms: asked,
  };
}

/** What banking answers a purchase that the account or the permission does not cover. */
function purchaseRefusal(scenario, { service, amount }) {
  const account = accountOf(scenario, service);
  if (account.balance && Number(amount) > Number(account.balance.available)) return [412, { error: "not enough on the account", code: "insufficient_funds" }];
  if (scenario === "capped" && Number(amount) > 10) return [412, { error: "over the cap", code: "mandate_cap" }];
  return null;
}

const settingsOf = new Map();
function notificationSettings(run, scenario) {
  if (!settingsOf.has(run)) {
    settingsOf.set(run, {
      topics: [
        { topic: "invest:fund:quy-nhon", label: "Quy Nhon", description: "News of the fund.", subscribed: false, email_enabled: false, required: false, required_reason: null },
        { topic: "invest:fee-terms", label: "Fee terms", description: "", subscribed: true, email_enabled: true, required: true, required_reason: "you are told before dearer terms bind" },
      ],
      channels: scenario === "channels" ? [{ channel: "in_app", label: "In the cabinet", description: "", enabled: true, account_enabled: true }, { channel: "email", label: "Email", description: "", enabled: true, account_enabled: false }, { channel: "telegram", label: "Telegram", description: "To your chat with the bot.", enabled: false, account_enabled: true }] : null,
      account: { in_app_enabled: true, email_enabled: true, email: "a@example.com", email_verified: true },
    });
  }
  return settingsOf.get(run);
}

const refused = (status, code) => [status, { error: code.replaceAll("_", " "), code }];
function membership(scenario) {
  if (scenario === "not-member") return refused(412, "not_a_member");
  if (scenario === "closed") return refused(412, "scope_closed");
  return null;
}
function setTopic(settings, { topic, subscribed, email_enabled }) {
  const found = settings.topics.find((one) => one.topic === topic);
  if (!found) return refused(400, "unknown_topic");
  if (typeof subscribed !== "boolean" || typeof email_enabled !== "boolean") return refused(400, "bad_request");
  if (found.required && (!subscribed || !email_enabled)) return refused(412, "required_topic");
  Object.assign(found, { subscribed, email_enabled });
  return [200, settings];
}
function setChannel(settings, { channel, enabled }) {
  if (settings.channels === null) return refused(501, "channels_unavailable");
  const found = settings.channels.find((one) => one.channel === channel);
  if (!found) return refused(400, "unknown_channel");
  if (typeof enabled !== "boolean") return refused(400, "bad_request");
  found.enabled = enabled;
  return [200, settings];
}

const readJson = async (req) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  return JSON.parse(text);
};

const signIn = (user) => [`invest_session=${user.repeat(43)}; Path=/; HttpOnly`, `invest_csrf=csrf-${user}; Path=/`];
const SIGN_OUT = ["invest_session=; Path=/; Max-Age=0", "invest_csrf=; Path=/; Max-Age=0"];

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://stub");
  const route = `${req.method} ${url.pathname}`;
  const user = /(?:^|;\s*)invest_session=([a-f1-3])/.exec(req.headers.cookie ?? "")?.[1];
  const answer = (status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };

  if (route === "GET /health") return answer(200, {});
  const csrf = /(?:^|;\s*)invest_csrf=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  // It clears no cookie, and sets one only for a live session that has no CSRF token.
  if (route === "GET /cabinet/api/auth/session") return answer(200, user ? sessionOf(user) : guest, user && !csrf ? { "set-cookie": "invest_csrf=csrf-minted; Path=/" } : {});
  if (route === "POST /cabinet/api/auth/logout") {
    if (!csrf || csrf !== req.headers["x-ev-csrf"]) return answer(403, { error: "csrf", code: "csrf" });
    const expected = req.headers["x-ev-expected-user"];
    if (user && expected !== undefined && expected !== userId(user)) return answer(409, { error: "another account is signed in now; reload the page", code: "user_mismatch" });
    res.writeHead(204, { "set-cookie": SIGN_OUT });
    return res.end();
  }
  if (route === "GET /cabinet/api/auth/login") {
    const back = new URL(url.searchParams.get("return_to") ?? "/cabinet", "http://stub");
    const failure = url.searchParams.get("auth_error");
    if (failure !== null) back.searchParams.set("auth_error", failure);
    const chosen = url.searchParams.get("prompt") === "select_account" ? "b" : "a";
    return answer(failure === null ? 302 : 303, {}, { location: back.pathname + back.search, ...(failure === null ? { "set-cookie": signIn(chosen) } : {}) });
  }
  if (UNAVAILABLE.has(`${user} ${route}`)) return answer(503, { error: "invest is unavailable", code: "unavailable" });
  const cookie = (name) => new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(req.headers.cookie ?? "")?.[1] ?? "";
  const account = cookie("stub_account");
  const forged = () => !csrf || csrf !== req.headers["x-ev-csrf"];
  if (route === "GET /cabinet/api/account" && user) {
    const service = url.searchParams.get("service") ?? "";
    if (service && !/^[a-z0-9_-]+$/.test(service)) return answer(...refused(400, "bad_request"));
    if (service && ![SERVICE, SA_SERVICE].includes(service)) return answer(...refused(404, "not_found"));
    if (account === "unavailable") return answer(...refused(503, "money_unavailable"));
    return answer(200, accountOf(account, service));
  }
  if (route === "POST /cabinet/api/account/mandate" && user) {
    if (forged()) return answer(...refused(403, "csrf"));
    const { idempotency_key: key } = await readJson(req);
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key ?? "")) return answer(...refused(400, "invalid_idempotency_key"));
    const origin = account === "foreign-grant" ? "https://evil.test" : "https://evinvest.ltd";
    // The same page whatever the key, as invest-core has one request per person and terms.
    return answer(200, { request_id: "r-1", grant_url: `${origin}/wallet/mandate?request=r-1`, expires_at: "1900000000" });
  }
  if (url.pathname.startsWith("/cabinet/api/notifications/") && user) {
    const scenario = cookie("stub_notify");
    const settings = notificationSettings(cookie("stub_run"), scenario);
    const change = { "POST /cabinet/api/notifications/topics": setTopic, "POST /cabinet/api/notifications/channels": setChannel }[route];
    if (change && forged()) return answer(...refused(403, "csrf"));
    const outsider = membership(scenario);
    if (outsider) return answer(...outsider);
    if (route === "GET /cabinet/api/notifications/settings") return answer(200, settings);
    if (change) return answer(...change(settings, await readJson(req)));
  }
  if (route === "POST /cabinet/api/funds/subscribe" && user) {
    const body = await readJson(req);
    return answer(...(purchaseRefusal(account, body) ?? subscribe(body)));
  }
  if (route === "GET /cabinet/api/funds/subscriptions" && user) return answer(200, { subscriptions: recorded(subscriptions), next_cursor: null });
  if (route === "POST /cabinet/api/funds/redeem" && user) return answer(...redeem(await readJson(req)));
  if (route === "POST /cabinet/api/funds/redemptions/cancel" && user) {
    const { redemption_id: id } = await readJson(req);
    const found = recorded(redemptions).find((record) => record.id === id);
    if (!found) return answer(404, { error: "not found", code: "not_found" });
    found.state = "cancelled";
    return answer(200, found);
  }
  if (route === "GET /cabinet/api/funds/redemptions" && user) return answer(200, { redemptions: recorded(redemptions), next_cursor: null });
  let body = (routesOf[user] ?? routes)[route];
  // The product of the scope `sa` is the same made-up one under its own name.
  if (url.searchParams.get("service") === SA_SERVICE && body !== undefined) body = { ...body, service: SA_SERVICE, ...(body.title ? { title: "Service Arb" } : {}) };
  if (body === undefined) {
    console.warn("MISS", route);
    return answer(404, { error: "not found", code: "not_found" });
  }
  return user ? answer(200, body) : answer(401, { error: "unauthenticated", code: "unauthenticated" });
}).listen(port, "127.0.0.1", () => console.log(`stub BFF on :${port}`));
