import { defineConfig, devices } from '@playwright/test';

// Focused asset-base checks can exercise the same consumers in dev and built preview.
const basePath = process.env.PLAYWRIGHT_BASE_PATH ?? '/';
const serverMode = process.env.PLAYWRIGHT_SERVER_MODE === 'dev' ? 'dev' : 'preview';
const previewOutput = serverMode === 'preview' && basePath === '/prototype/' &&
  process.env.PLAYWRIGHT_VERIFY_PREFIX === '1' ? ' --outDir=dist-verify-prefix' : '';
const baseURL = `http://127.0.0.1:4173${basePath}`;

export const redundantProfileJourneys = [
  // Desktop and portrait enact the full Guarded lifecycle. Landscape checks its tighter badge layout.
  /^mobile-landscape .*shared Guarded lifecycle: dungeon miss$/,
  /^(?!mobile-landscape ).*landscape touch keeps the resumed Guarded badge visible and noninteractive$/,
  /^(?:mobile-portrait|mobile-landscape|portrait-webkit|landscape-webkit) .*@desktop-keyboard(?: |$)/,
  // Frost Snare exercises wheel zoom, native Chromium pinch, and WebKit pointer gestures.
  /^(?:mobile-landscape|desktop-webkit|portrait-webkit) .*staged Mage Frost Snare cancels invalid casts and restores the active badge$/,
  // Cover an occupied loot tile with a landscape Chromium tap and a desktop WebKit click.
  /^(?:desktop|mobile-portrait|portrait-webkit|landscape-webkit) .*ground loot: entering an occupied pile starts combat and closes inventory$/,
  // Tagged scenarios keep desktop and one touch orientation per engine.
  /^(?:mobile-portrait|portrait-webkit) .*@mobile-landscape(?: |$)/,
  /^(?:mobile-landscape|landscape-webkit|acceptance-webkit-landscape) .*@mobile-portrait(?: |$)/,
  // Keep desktop Chromium and portrait WebKit for paired desktop and touch interactions.
  /^(?:mobile-portrait|mobile-landscape|desktop-webkit|landscape-webkit|acceptance-webkit-landscape) .*@desktop-chromium-portrait-webkit(?: |$)/,
  // The full battle-log journey also verifies these controls on its two profiles.
  /^(?:desktop|portrait-webkit) .*@battle-log-controls(?: |$)/,
  // One real reload per engine verifies that boot leaves the automatic pickup unscheduled.
  /^(?:mobile-portrait|mobile-landscape|portrait-webkit|landscape-webkit) .*reload before the pending step restores the ground pile without surprise movement or collection$/,
  // Keep cutscene witnesses on the profiles that exercise distinct input, playback or save paths.
  /^(?!(?:desktop|landscape-webkit) ).*dungeon victory cutscene: skip /,
  /^(?!(?:mobile-portrait|desktop-webkit) ).*dungeon victory cutscene: complete /,
  /^(?!mobile-portrait ).*dungeon victory cutscene: disabled /,
  /^(?!(?:desktop|portrait-webkit) ).*dungeon victory cutscene: reduced /,
  /^(?!desktop ).*dungeon victory cutscene: (?:missing|tab preference|stalled|hidden) /,
  /^(?!(?:desktop|portrait-webkit) ).*dungeon victory cutscene: slow /,
  /^(?!portrait-webkit ).*dungeon victory cutscene: autoplay blocked /,
  /^(?!(?:mobile-landscape|portrait-webkit) ).*dungeon defeat cutscene: skip /,
  /^(?!portrait-webkit ).*dungeon defeat cutscene: disabled /,
  /^(?!desktop ).*dungeon defeat cutscene: reload reaches /,
  /^(?!desktop ).*dungeon defeat cutscene: reload with a pending save (?:keeps a replacement save|accepts an identical concurrent save)/,
  /^(?!portrait-webkit ).*dungeon defeat cutscene: reload with a pending save (?:rejects a different defeat|rechecks after writer admission is denied)/,
  /^(?!(?:desktop|acceptance-webkit-portrait) ).*main menu: routine cutscene preference persists after reload/,
  // Preference logic is covered with real component events in Node. Keep native keyboard,
  // Chromium portrait touch, WebKit landscape touch, and real cross-tab events in both engines.
  ...(process.env.PLAYWRIGHT_LAYOUT_FULL_MATRIX === '1' ? [] : [
    /^(?!(?:desktop|mobile-portrait|acceptance-webkit-landscape) ).*main menu: starting floor layout persists and applies only to new local dungeons$/,
    /^(?!(?:desktop|acceptance-webkit-portrait) ).*main menu: starting floor layout reflects preference changes from another tab$/,
  ]),
  // Each saved/manual, saved/automatic and unsaved journey runs once in routine CI.
  /^(?!desktop-webkit ).*saved menu dungeon keeps proof tools hidden across legal encounters .*@full-first-floor/,
  /^(?!landscape-webkit ).*testing dungeon legally clears a floor, descends and backtracks without accessing saves .*@full-first-floor/,
  /^(?!mobile-portrait ).*saved menu dungeon auto-collects loot across a complete first floor .*@full-first-floor/,
];

export default defineConfig({
  testDir: './tests',
  grepInvert: redundantProfileJourneys,
  testMatch: '**/*.spec.ts',
  // Telemetry and ranked finish witnesses need their dedicated fake-service configs.
  // Fireball targeting and the Haste Wait prompt mount a source fixture page, which the built app does not serve.
  testIgnore: ['**/dungeon-extended.spec.ts', '**/dungeon-smoke.spec.ts', '**/dungeon-telemetry.spec.ts', '**/ranked-finish-witness.spec.ts',
    '**/fireball-targeting.spec.ts', '**/haste-wait.spec.ts'],
  // Phaser renderers share the host GPU; serialize to avoid headless boot contention.
  workers: 1,
  use: {
    baseURL,
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
  webServer: {
    command: `npm run ${serverMode} -- --base=${basePath} --port 4173 --strictPort${previewOutput}`,
    url: baseURL,
    reuseExistingServer: false,
  },
  projects: [
    // 1.64 forwards descriptor.screen; retain the former viewport-based screen.
    { name: 'desktop', use: { ...devices['Desktop Chrome'], screen: undefined, channel: 'chromium' } },
    { name: 'mobile-portrait', use: { ...devices['Pixel 7'], screen: undefined, channel: 'chromium' } },
    { name: 'mobile-landscape', use: { ...devices['Pixel 7'], screen: undefined, channel: 'chromium', viewport: { width: 915, height: 412 } } },
  ],
});
