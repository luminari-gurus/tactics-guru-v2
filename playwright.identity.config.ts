import { defineConfig, devices } from '@playwright/test';

// Review evidence only: photographs every inventoried screen from fixed saves. It is not a
// regression suite. IDENTITY_OUT names the output folder, so two revisions can be compared.
export default defineConfig({
  testDir: './tests',
  testMatch: 'visual-identity.probe.ts',
  workers: 1,
  timeout: 120_000,
  reporter: 'line',
  use: { baseURL: 'http://127.0.0.1:4196', reducedMotion: 'reduce' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, channel: 'chromium' } },
    { name: 'portrait', use: { ...devices['Pixel 7'], channel: 'chromium' } },
    { name: 'landscape', use: { ...devices['Pixel 7'], channel: 'chromium', viewport: { width: 915, height: 412 } } },
  ],
  webServer: {
    // Fixture pages under tests/ are only served by the development server.
    command: 'npm run dev -- --port 4196 --strictPort',
    url: 'http://127.0.0.1:4196',
    reuseExistingServer: false,
    // Reserved example hosts: enough to show the signed-out account form. Nothing is submitted.
    env: {
      VITE_LEADERBOARD_API_ORIGIN: 'https://api.example.com',
      VITE_LEADERBOARD_SUPABASE_URL: 'https://auth.example.com',
      VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
    },
  },
});
