import { defineConfig } from '@playwright/test';
import exploration from './playwright.exploration.config';

// Diagnostic only: include desktop WebKit even though the routine stairs test is portrait-only on WebKit.
export default defineConfig({
  ...exploration,
  testMatch: ['**/dungeon-exploration.spec.ts', '**/dungeon-stair-reload.probe.ts'],
  grep: /stairs travel once per entry|reload unavailable stairs with compass/,
  grepInvert: [],
});
