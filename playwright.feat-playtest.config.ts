import { defineConfig, devices } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4287/';
const directory = process.env.FEAT_RESUME_ONLY === '1' ? 'tmp/feat-resume' : 'tmp/feat-start';

export default defineConfig({
  workers: 1, retries: 0, timeout: 120_000, testDir: './tests', testMatch: '**/feat-playtest.probe.ts',
  use: { baseURL, actionTimeout: 7000, reducedMotion: 'reduce', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { command: 'npm run preview -- --port 4287 --strictPort --outDir ' + directory, url: baseURL },
  projects: [
    { name: 'desktop', testMatch: ['**/feat-playtest.probe.ts', '**/feat-history.probe.ts'], use: { ...devices['Desktop Chrome'], channel: 'chromium' } },
    { name: 'mobile-portrait', use: { ...devices['Pixel 7'], channel: 'chromium' } },
    { name: 'mobile-landscape', use: { ...devices['Pixel 7'], channel: 'chromium', viewport: { width: 915, height: 412 } } },
    { name: 'desktop-webkit', use: { ...devices['Desktop Safari'], screen: undefined } },
    { name: 'portrait-webkit', use: { ...devices['iPhone 13'], screen: undefined } },
    { name: 'landscape-webkit', use: { ...devices['iPhone 13'], screen: undefined, viewport: { width: 844, height: 390 } } },
  ],
});
