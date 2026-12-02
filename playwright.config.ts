import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  timeout: 90_000,
  // Each test starts its own dev server, so source edits can be slow when tests run in parallel.
  expect: { timeout: 10_000 },
  use: { browserName: 'chromium', viewport: { width: 1440, height: 920 }, trace: 'retain-on-failure' },
});
