import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests', testMatch: ['ranked-finish-witness.spec.ts', 'fireball-targeting.spec.ts', 'haste-wait.spec.ts'], workers: 1,
  use: { baseURL: 'http://127.0.0.1:4179', headless: true },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } } },
    { name: 'mobile-portrait', use: { ...devices['Pixel 7'] } },
    { name: 'mobile-landscape', use: { ...devices['Pixel 7'], viewport: { width: 915, height: 412 } } },
    { name: 'desktop-webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'portrait-webkit', use: { ...devices['iPhone 13'] } },
    { name: 'landscape-webkit', use: { ...devices['iPhone 13'], viewport: { width: 844, height: 390 } } },
  ],
  webServer: {
    command: 'npm run dev -- --port 4179 --strictPort',
    url: 'http://127.0.0.1:4179', reuseExistingServer: false,
    env: {
      VITE_LEADERBOARD_API_ORIGIN: 'https://api.example.com',
      VITE_LEADERBOARD_SUPABASE_URL: 'https://auth.example.com',
      VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
      VITE_POSTHOG_ENABLED: 'true', VITE_POSTHOG_KEY: 'phc_fixture',
      VITE_POSTHOG_HOST: 'https://us.i.posthog.com', VITE_POSTHOG_TEST_OPT_IN: 'true',
    },
  },
});
