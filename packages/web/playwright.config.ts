import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests for the new web app against a live engine. Start the engine (default :8088) and the dev
 * server (`pnpm dev`, :5180) first, then `pnpm e2e`.
 * - WEB_BASE_URL: the web app (default http://localhost:5180); its /api proxy reaches the engine.
 * - PW_CHROMIUM_PATH: optional Chromium executable when the bundled browser is not installed.
 * `@playwright/test` comes from the repo root's dev dependencies.
 */
export default defineConfig({
  testDir: './e2e',
  // Each test builds a fresh company first, which can take minutes on a busy shared stack.
  timeout: 300_000,
  workers: 1,
  retries: 0,
  outputDir: './test-results',
  use: {
    baseURL: process.env.WEB_BASE_URL ?? 'http://localhost:5180',
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
});
