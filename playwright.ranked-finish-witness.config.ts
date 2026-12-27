import { defineConfig, devices } from '@playwright/test';

// The Haste Wait pair has equivalent decision/command coverage in haste.test.ts.
// Keep the real desktop keyboard/click and portrait WebKit touch journeys by
// default; the full six-profile diagnostic remains explicitly selectable.
const redundantHasteProfiles = process.env.PLAYWRIGHT_HASTE_FULL_MATRIX === '1' ? [] : ['**/haste-wait.spec.ts'];

export default defineConfig({
  testDir: './tests', testMatch: ['ranked-finish-witness.spec.ts', 'fireball-targeting.spec.ts', 'haste-wait.spec.ts'], workers: 1,
  use: { baseURL: 'http://127.0.0.1:4179', headless: true },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } } },
    { name: 'mobile-portrait', testIgnore: redundantHasteProfiles, use: { ...devices['Pixel 7'] } },
    { name: 'mobile-landscape', testIgnore: redundantHasteProfiles, use: { ...devices['Pixel 7'], viewport: { width: 915, height: 412 } } },
    { name: 'desktop-webkit', testIgnore: redundantHasteProfiles, use: { ...devices['Desktop Safari'] } },
    { name: 'portrait-webkit', use: { ...devices['iPhone 13'] } },
    { name: 'landscape-webkit', testIgnore: redundantHasteProfiles, use: { ...devices['iPhone 13'], viewport: { width: 844, height: 390 } } },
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
