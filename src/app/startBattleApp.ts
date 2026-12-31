import { reportFailure } from '../telemetry/telemetry';
import '../ui/theme/theme.css';
import '../style.css';
import { diagnosticsSnapshot, measurements } from '../diagnostics/browser';
import { mountBattleLayout } from '../ui/battleLayout';
import { appEntry } from './entry';
import { bestiaryHref } from './routes';

const container = document.querySelector<HTMLElement>('#game')!;
const statusLabel = document.querySelector<HTMLElement>('#fit-status')!;
const restartButton = document.querySelector<HTMLButtonElement>('#fit-restart')!;
const snapshotButton = document.querySelector<HTMLButtonElement>('#fit-snapshot')!;
const opacitySlider = document.querySelector<HTMLInputElement>('#tree-opacity')!;
const audioButton = document.querySelector<HTMLButtonElement>('#audio-play')!;
const report = document.querySelector<HTMLElement>('#fit-report')!;
let restart: (() => void) | undefined;
const qbert = appEntry.route === 'qbert';
const contentSmoke = !qbert && new URLSearchParams(location.search).get('scene') === 'content-smoke';
const battle = qbert || (!contentSmoke && new URLSearchParams(location.search).get('scene') !== 'proof');
if (battle) {
  if (!appEntry.practice) {
    const runLink=document.createElement('a');runLink.href=`${import.meta.env.BASE_URL}run`;runLink.textContent='Play three-encounter run';runLink.className='run-entry-link';
    document.querySelector('#fit-panel')!.append(runLink);
  }
  document.querySelector<HTMLElement>('#battle-controls')!.hidden = false;
  document.querySelector<HTMLElement>('#fit-panel')!.setAttribute('aria-label', 'Battle controls');
  document.querySelector<HTMLElement>('#board-caption')!.textContent = 'Gold: active · White: selected · Teal: reachable · Tap to select · Drag to pan · Wheel/pinch to zoom · Keyboard: arrows, Enter selects, Escape cancels';
  restartButton.textContent = 'Restart battle';
  if (appEntry.practice) document.querySelector<HTMLElement>('#battle-heading h1')!.textContent = 'Bestiary practice';
  if (qbert) document.querySelector<HTMLElement>('#battle-heading h1')!.textContent = 'Q*bert Pyramid';
  mountBattleLayout();
}
if (!battle && !contentSmoke) {
  document.querySelector<HTMLElement>('#fit-panel')!.setAttribute('aria-label', 'Proof scene diagnostics');
  restartButton.textContent = 'Restart proof scene';
  restartButton.hidden = false;
  document.querySelectorAll<HTMLElement>('#fit-board-controls, #fit-measurements, #board-caption').forEach(element => { element.hidden = false; });
}
if (contentSmoke) {
  document.querySelectorAll('#fit-panel > :not(.fit-controls), .fit-controls > :not(#fit-status)').forEach(element => { (element as HTMLElement).hidden = true; });
}

function setStatus(state: 'loading' | 'ready' | 'error'): void {
  statusLabel.textContent = state === 'ready' ? (contentSmoke ? 'Content ready' : battle ? 'Battle ready' : 'Ready') : 'Loading';
  container.dataset.ready = String(state === 'ready');
  container.dataset.run = String(measurements.snapshot().run);
  restartButton.disabled = state !== 'ready';
  document.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('#move-start, #move-destination').forEach(control => { control.disabled = state !== 'ready' || (control.id === 'move-start' && !document.querySelector<HTMLSelectElement>('#move-destination')!.value); });
  opacitySlider.disabled = state !== 'ready';
  // The scene-owned audio adapter enables this button itself once the tone is loaded.
  if (state !== 'ready') audioButton.disabled = true;
  if (state !== 'ready') document.querySelectorAll<HTMLButtonElement>('#battle-controls button').forEach(button => { button.disabled = true; });
  document.querySelectorAll<HTMLButtonElement>('[data-fixture]').forEach(button => { button.disabled = state !== 'ready'; });
}

function showError(message: string, handled = true): void {
  if (handled) reportFailure('scene_load', { route: 'battle' });
  setStatus('error');
  statusLabel.textContent = `Error: ${message}. Reload the page to retry.`;
  container.dataset.ready = 'false';
  restartButton.disabled = true;
}

// Application-owned controls are bound once, never on scene restart.
restartButton.addEventListener('click', () => {
  if (restartButton.disabled || !restart) return;
  restartButton.focus();
  if (!battle) setStatus('loading');
  try { restart(); } catch { showError('Could not restart the scene'); }
});
snapshotButton.addEventListener('click', () => { report.textContent = JSON.stringify(diagnosticsSnapshot(), null, 2); });
window.fitDiagnostics = diagnosticsSnapshot;
window.addEventListener('error', () => showError('The scene encountered a runtime error', false));
window.addEventListener('unhandledrejection', () => showError('The scene encountered an asynchronous error', false));

try {
  const variant = appEntry.practice ? (await import('./bestiary')).practiceBattle(appEntry.practice)
    : qbert ? await import('../content/qbertPyramid').then(m => ({ catalog: m.qbertCatalog, mapId: m.QBERT_MAP_ID, style: m.QBERT_BOARD_STYLE })) : undefined;
  if (variant === null) {
    setStatus('error');
    statusLabel.textContent = 'Practice unavailable. Encounter these opponents in a dungeon on this device first.';
    statusLabel.setAttribute('role', 'alert');
    const back = document.createElement('a');
    back.href = bestiaryHref(appEntry.practice!, import.meta.env.BASE_URL);
    back.textContent = 'Back to Bestiary';
    back.className = 'run-entry-link';
    document.querySelector('#battle-scroll')!.append(back);
  } else {
    const { startProof } = await import('../phaser/start');
    restart = startProof(setStatus, showError, variant);
  }
} catch {
  showError('Could not load or start Phaser');
}
