import { mountTelemetryPreferences } from './telemetry/preferences';
import { startTelemetry } from './telemetry/browser';
import { reportFailure } from './telemetry/telemetry';
import { consumeAccountCallback } from './accounts/links';
import { appEntry } from './app/entry';
import { telemetryEligible } from './app/routes';
import { showGameError } from './ui/gameError';
import { reportApplicationLoadFailure } from './diagnostics/applicationLoadFailure';

const { route } = appEntry;
const localBuild = import.meta.env.VITE_LOCAL_FEAT_PLAYTEST;
const playtest = (localBuild === 'start' || localBuild === 'resume') && !import.meta.env.VITE_LEADERBOARD_API_ORIGIN &&
  location.pathname === import.meta.env.BASE_URL && !appEntry.tutorial &&
  (route === 'dungeon' && appEntry.persistent || route === 'run') &&
  new URLSearchParams(location.search).get('feats') === 'local';
// Menu, the transient /dungeon testing entry and the /qbert prototype have no approved
// collection taxonomy. Start before game code loads so load failures are captured.
if (!playtest && telemetryEligible(appEntry)) startTelemetry(appEntry);
// Direct links to the other gameplay modes bypass the menu and Dungeon account clients.
if (!appEntry.practice && (route === 'battle' || route === 'run') &&
    (import.meta.env.VITE_D1_ACCOUNT_ORIGIN || import.meta.env.VITE_LEADERBOARD_API_ORIGIN)) {
  void import('./accounts/playerAccount').then(({ createPlayerAccount }) => createPlayerAccount()).catch(() => {});
}
try {
  if (playtest) {
    const { startFeatPlaytest } = await import('./app/startFeatPlaytest');
    await startFeatPlaytest(route === 'run' ? 'short-run' : 'local-dungeon', localBuild);
  } else if (route === 'menu') {
    const accountCallback = consumeAccountCallback();
    const { startMainMenu } = await import('./ui/mainMenu');
    await startMainMenu(accountCallback);
  } else if (route === 'dungeon') {
    await import('./app/startDungeonApp');
  } else if (route === 'run') {
    await import('./app/startRunApp');
  } else if (route === 'map') {
    const { startMap } = await import('./map/view');
    const disposeMap = startMap();
    import.meta.hot?.on('vite:beforeFullReload', disposeMap);
  } else {
    await import('./app/startBattleApp');
  }
} catch (error) {
  reportApplicationLoadFailure(error, route);
  reportFailure('application_load', { phase: 'entry' }, error);
  showGameError('Error: Could not load the application. Reload the page to retry.');
}

const privacyTools = document.querySelector<HTMLElement>('#battle-scroll') ?? document.querySelector<HTMLElement>('#fit-panel, #map-page');
if (route !== 'menu' && privacyTools) mountTelemetryPreferences(privacyTools);
