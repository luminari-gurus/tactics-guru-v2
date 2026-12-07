import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './tests', testMatch: 'ranked-finish-witness.spec.ts', workers: 1,
  use: { baseURL: 'http://127.0.0.1:4179', headless: true, launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } },
  webServer: { command: 'npm run dev -- --port 4179 --strictPort', url: 'http://127.0.0.1:4179', reuseExistingServer: false } });
