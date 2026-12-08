import { defineConfig, devices } from '@playwright/test';

// This fixture imports application source directly and therefore requires Vite dev.
export default defineConfig({
  testDir: './tests',
  testMatch: '**/defeated-move.spec.ts',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  use: { baseURL: 'http://127.0.0.1:4272' },
  webServer: {
    command: 'npm run dev -- --port 4272 --strictPort',
    url: 'http://127.0.0.1:4272',
    reuseExistingServer: false,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], screen: undefined, channel: 'chromium', launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } } },
    { name: 'mobile-portrait', use: { ...devices['Pixel 7'], screen: undefined, channel: 'chromium', launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } } },
    { name: 'mobile-landscape', use: { ...devices['Pixel 7'], screen: undefined, channel: 'chromium', viewport: { width: 915, height: 412 }, launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } } },
    { name: 'portrait-webkit', use: { ...devices['iPhone 13'], screen: undefined } },
  ],
});
