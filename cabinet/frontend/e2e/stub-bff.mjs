// A stand-in for the invest BFF: just enough JSON for the smoke spec, no Rust stack.
// A request with a session cookie is a signed-in investor; one without is a guest.
// An unknown route answers 404 and is logged as MISS.
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 50972);

const investor = {
  authenticated: true,
  permissions: [],
  user: { userId: "u1", email: "dev@example.com", emailVerified: true, status: "active", role: "investor", isAdmin: false, roleIsBreakGlass: false },
};
const guest = { authenticated: false, permissions: [] };

const routes = {
  "GET /cabinet/api/allocations": { allocations: [] },
  "GET /cabinet/api/funds/positions": { positions: [] },
  "GET /cabinet/api/funds/redemptions": { redemptions: [] },
};

createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://stub").pathname;
  const signedIn = /(^|;\s*)invest_session=/.test(req.headers.cookie ?? "");
  const body =
    path === "/health" ? {} : path === "/cabinet/api/auth/session" ? (signedIn ? investor : guest) : routes[`${req.method} ${path}`];
  if (body === undefined) console.warn("MISS", req.method, path);
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "application/json" });
  res.end(JSON.stringify(body ?? { error: "not found" }));
}).listen(port, "127.0.0.1", () => console.log(`stub BFF on :${port}`));
