// A stand-in for the invest BFF: just enough JSON for the smoke spec, no Rust stack.
// The session cookie's first letter is the user, "a" or "b"; any other is a session that has
// ended, whose cookies stay in the browser. That caller, like one without a cookie, is a guest,
// and a data route answers them 401, as the BFF does. The login needs no provider: it signs
// "a" in and goes back, or "b" after the account chooser; with an auth_error it only goes back. An unknown route answers 404 and is logged as MISS.
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 50972);

const userId = (id) => `00000000-0000-4000-8000-00000000000${id}`;
const investor = (id) => ({
  authenticated: true,
  permissions: [],
  user: { userId: userId(id), email: `${id}@example.com`, emailVerified: true, status: "active", role: "investor", isAdmin: false, roleIsBreakGlass: false },
});
const guest = { authenticated: false, permissions: [] };

const routes = {
  "GET /cabinet/api/allocations": { allocations: [] },
  "GET /cabinet/api/funds/positions": { positions: [] },
  "GET /cabinet/api/funds/redemptions": { redemptions: [] },
};

const signIn = (user) => [`invest_session=${user.repeat(43)}; Path=/; HttpOnly`, `invest_csrf=csrf-${user}; Path=/`];
const SIGN_OUT = ["invest_session=; Path=/; Max-Age=0", "invest_csrf=; Path=/; Max-Age=0"];

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://stub");
  const route = `${req.method} ${url.pathname}`;
  const user = /(?:^|;\s*)invest_session=([ab])/.exec(req.headers.cookie ?? "")?.[1];
  const answer = (status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };

  if (route === "GET /health") return answer(200, {});
  const csrf = /(?:^|;\s*)invest_csrf=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  // It clears no cookie, and sets one only for a live session that has no CSRF token.
  if (route === "GET /cabinet/api/auth/session") return answer(200, user ? investor(user) : guest, user && !csrf ? { "set-cookie": "invest_csrf=csrf-minted; Path=/" } : {});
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
  const body = routes[route];
  if (body === undefined) {
    console.warn("MISS", route);
    return answer(404, { error: "not found", code: "not_found" });
  }
  return user ? answer(200, body) : answer(401, { error: "unauthenticated", code: "unauthenticated" });
}).listen(port, "127.0.0.1", () => console.log(`stub BFF on :${port}`));
