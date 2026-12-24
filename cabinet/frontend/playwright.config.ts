import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineConfig, devices } from "@playwright/test";

// The smoke run needs no Rust stack: `e2e/stub-bff.mjs` answers for the BFF, and `next dev`
// rewrites /cabinet/api/* to it. Both are started here.
const STUB_PORT = 50972;
const APP_PORT = 3972;

export default defineConfig({
  testDir: "e2e",
  // Outside the repository: traces and screenshots are never committed.
  outputDir: join(tmpdir(), "invest-cabinet-playwright"),
  // `next dev` compiles a route on its first visit.
  timeout: 90_000,
  expect: { timeout: 30_000 },
  workers: 1,
  reporter: "list",
  use: { baseURL: `http://localhost:${APP_PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "desktop-1440", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "phone-390", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  ],
  webServer: [
    { command: `node e2e/stub-bff.mjs ${STUB_PORT}`, url: `http://127.0.0.1:${STUB_PORT}/health`, stdout: "pipe" },
    {
      command: `npx next dev -p ${APP_PORT}`,
      url: `http://localhost:${APP_PORT}/cabinet/en`,
      timeout: 180_000,
      env: { CABINET_BACKEND_URL: `http://127.0.0.1:${STUB_PORT}`, AUTH_COOKIE_SECURE: "false", NEXT_TELEMETRY_DISABLED: "1" },
    },
  ],
});
