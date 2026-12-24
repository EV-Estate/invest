// A stand-in for the invest BFF: just enough JSON for the smoke spec, no Rust stack.
// The session cookie's first letter is the user; without a cookie the caller is a guest, and
// a data route answers them 401, as the BFF does. The login needs no provider: it signs
// "a" in and goes back. An unknown route answers 404 and is logged as MISS.
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 50972);

const investor = (id) => ({
  authenticated: true,
  permissions: [],
  user: { userId: `user-${id}`, email: `${id}@example.com`, emailVerified: true, status: "active", role: "investor", isAdmin: false, roleIsBreakGlass: false },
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
  const user = /(?:^|;\s*)invest_session=(\w)/.exec(req.headers.cookie ?? "")?.[1];
  const answer = (status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };

  if (route === "GET /health") return answer(200, {});
  if (route === "GET /cabinet/api/auth/session") return answer(200, user ? investor(user) : guest);
  if (route === "POST /cabinet/api/auth/logout") {
    const csrf = /(?:^|;\s*)invest_csrf=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    return csrf && csrf === req.headers["x-ev-csrf"] ? answer(200, {}, { "set-cookie": SIGN_OUT }) : answer(403, { error: "csrf" });
  }
  if (route === "GET /cabinet/api/auth/login") {
    return answer(302, {}, { location: url.searchParams.get("return_to") ?? "/cabinet", "set-cookie": signIn("a") });
  }
  const body = routes[route];
  if (body === undefined) {
    console.warn("MISS", route);
    return answer(404, { error: "not found" });
  }
  return user ? answer(200, body) : answer(401, { error: "unauthenticated" });
}).listen(port, "127.0.0.1", () => console.log(`stub BFF on :${port}`));
