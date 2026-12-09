import { defineConfig } from "@playwright/test";

/**
 * End-to-end checks against a RUNNING stack (API + job runner + web). They skip
 * unless the E2E_* accounts are set; see e2e/README.md.
 */
export default defineConfig({
  testDir: "./e2e",
  // A real unlearning job (reference retrain + ladder) takes minutes on CPU.
  timeout: 30 * 60_000,
  expect: { timeout: 30_000 },
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    // An installed browser channel, so no browser download is needed (msedge, chrome...).
    channel: process.env.E2E_CHANNEL ?? "msedge",
    viewport: { width: 1440, height: 1000 },
    // Headless WebGL may need the software rasteriser.
    launchOptions: { args: ["--enable-unsafe-swiftshader"] },
  },
});
