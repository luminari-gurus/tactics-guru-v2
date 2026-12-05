import { defineConfig, devices } from '@playwright/test';
import base from './playwright.regression.config';

// Special-purpose mocked-ingestion suite (#422). It builds with a fake public token and
// the automation opt-in, so it never shares a build or server with ordinary suites.
const port = 4288;
const baseURL = `http://127.0.0.1:${port}/`;
export default defineConfig({
  ...base,
  testMatch: '**/dungeon-telemetry.spec.ts',
  testIgnore: [],
  grepInvert: undefined,
  retries: 0,
  use: { ...base.use, baseURL, trace: 'retain-on-failure' },
  webServer: {
    command: `npm run build -- --outDir tmp/telemetry-dist && npm run preview -- --outDir tmp/telemetry-dist --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      VITE_POSTHOG_ENABLED: 'true', VITE_POSTHOG_KEY: 'phc_test', VITE_POSTHOG_HOST: 'https://us.i.posthog.com',
      VITE_POSTHOG_DEV_OPT_IN: 'false', VITE_POSTHOG_TEST_OPT_IN: 'true', VITE_POSTHOG_VERIFY_ERROR: 'false',
    },
  },
  projects: [
    { name: 'telemetry-desktop', use: { ...devices['Desktop Chrome'], screen: undefined, channel: 'chromium' } },
    { name: 'telemetry-webkit', use: { ...devices['iPhone 13'], screen: undefined, launchOptions: {} } },
  ],
});
