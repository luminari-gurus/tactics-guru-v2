import { defineConfig, devices } from '@playwright/test';

// The Haste Wait pair has equivalent decision/command coverage in haste.test.ts.
// Keep the real desktop keyboard/click and portrait WebKit touch journeys by
// default; the full six-profile diagnostic remains explicitly selectable.
const redundantHasteProfiles = process.env.PLAYWRIGHT_HASTE_FULL_MATRIX === '1' ? [] : ['**/haste-wait.spec.ts'];

// Keep both Fireball skins on desktop in each engine (Escape, click, review),
// plus one real touch orientation per engine and skin. The omitted touch
// permutations repeat the same saved-fixture command, warning and footprint.
const fullFireball = process.env.PLAYWRIGHT_FIREBALL_FULL_MATRIX === '1';
const omitRail = fullFireball ? [] : [/Fireball rail: the drawn area and named units match the cast, and cancelling spends nothing$/];
const omitRadial = fullFireball ? [] : [/Fireball radial: aiming at a tile reviews the same area before it can be cast$/];

export default defineConfig({
  testDir: './tests', testMatch: ['ranked-finish-witness.spec.ts', 'fireball-targeting.spec.ts', 'haste-wait.spec.ts'], workers: 1,
  use: { baseURL: 'http://127.0.0.1:4179', headless: true },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } } },
    { name: 'mobile-portrait', grepInvert: omitRadial, testIgnore: redundantHasteProfiles, use: { ...devices['Pixel 7'] } },
    { name: 'mobile-landscape', grepInvert: omitRail, testIgnore: redundantHasteProfiles, use: { ...devices['Pixel 7'], viewport: { width: 915, height: 412 } } },
    { name: 'desktop-webkit', testIgnore: redundantHasteProfiles, use: { ...devices['Desktop Safari'] } },
    { name: 'portrait-webkit', grepInvert: omitRail, use: { ...devices['iPhone 13'] } },
    { name: 'landscape-webkit', grepInvert: omitRadial, testIgnore: redundantHasteProfiles, use: { ...devices['iPhone 13'], viewport: { width: 844, height: 390 } } },
  ],
  webServer: {
    command: process.env.RANKED_PRODUCTION_WITNESS === '1'
      ? 'npx vite build && npx vite preview --host 127.0.0.1 --port 4179 --strictPort'
      : 'npm run dev -- --port 4179 --strictPort',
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
