import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Logic-level tests in Node: the rules the screens obey live in plain modules (`lib/`),
// so no DOM is needed. The browser smoke lives in `e2e/` and runs under Playwright.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
