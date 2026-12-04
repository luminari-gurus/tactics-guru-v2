import { routineCutscenesEnabled } from './cutscenePreference';
import type { BattleDialogs } from './dialogs';
import { publicAssetUrl } from './publicAssetUrl';

export interface Cutscene {
  readonly title: string;
  readonly path: string;
  readonly category: 'routine' | 'progression';
}

export const battleCutscenes = {
  playerWin: { title: 'Victory', path: '/cutscenes/victory.mp4', category: 'routine' },
  playerLoss: { title: 'Defeat', path: '/cutscenes/defeat.mp4', category: 'routine' },
} as const satisfies Record<string, Cutscene>;

// Bound both startup and total time so a stalled download cannot hold the outcome UI.
const STARTUP_TIMEOUT_MS = 2000;
const PLAYBACK_TIMEOUT_MS = 7000;
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function cutsceneEligible(clip: Cutscene): boolean {
  return !document.hidden && !matchMedia(REDUCED_MOTION).matches
    && (clip.category !== 'routine' || routineCutscenesEnabled());
}

function onCutsceneInterrupted(stop: () => void, signal: AbortSignal): void {
  window.addEventListener('pagehide', stop, { signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); }, { signal });
  matchMedia(REDUCED_MOTION).addEventListener('change', event => { if (event.matches) stop(); }, { signal });
}

/**
 * Download an eligible clip before any cutscene UI appears. Settles with null when the clip
 * is ineligible, unavailable, aborted or not downloaded within the startup limit.
 */
export async function loadCutscene(clip: Cutscene, scene: AbortSignal): Promise<Blob | null> {
  if (scene.aborted || !cutsceneEligible(clip)) return null;
  const download = new AbortController();
  const { signal } = download;
  const stop = () => download.abort();
  scene.addEventListener('abort', stop, { signal });
  onCutsceneInterrupted(stop, signal);
  const startup = window.setTimeout(stop, STARTUP_TIMEOUT_MS);
  // Buffer these short clips before playback. Mobile WebKit can stall on the HTTP media source.
  try {
    const response = await fetch(publicAssetUrl(clip.path), { signal });
    return response.ok ? await response.blob() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(startup);
    stop();
  }
}

export function playCutscene(
  dialogs: BattleDialogs, clip: Cutscene, media: Blob, scene: AbortSignal, complete: () => void,
): void {
  if (scene.aborted) return;
  if (!cutsceneEligible(clip)) {
    complete();
    return;
  }

  const playback = new AbortController();
  const { signal } = playback;
  const video = document.createElement('video');
  video.className = 'cutscene-video';
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('aria-hidden', 'true');
  const mediaUrl = URL.createObjectURL(media);
  video.src = mediaUrl;

  let startupTimeout: number;
  let playbackTimeout: number;
  const cleanup = () => {
    playback.abort();
    clearTimeout(startupTimeout);
    clearTimeout(playbackTimeout);
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
    URL.revokeObjectURL(mediaUrl);
  };
  const finish = () => {
    if (signal.aborted) return;
    const ownsDialog = dialogs.element.contains(video);
    cleanup();
    if (!ownsDialog) return;
    if (dialogs.open) dialogs.close(complete);
    else complete();
  };

  scene.addEventListener('abort', () => {
    const ownsDialog = dialogs.element.contains(video);
    cleanup();
    if (ownsDialog && dialogs.open) dialogs.close();
  }, { signal });
  onCutsceneInterrupted(finish, signal);
  video.addEventListener('playing', () => clearTimeout(startupTimeout), { once: true, signal });
  video.addEventListener('ended', finish, { signal });
  video.addEventListener('error', finish, { signal });
  dialogs.showChoices(clip.title, video, [
    { id: 'cutscene-skip', label: 'Skip cutscene', run: finish, keepOpen: true },
  ], finish);

  // The clip is already downloaded; these bound decoding, autoplay and total playback.
  startupTimeout = window.setTimeout(finish, STARTUP_TIMEOUT_MS);
  playbackTimeout = window.setTimeout(finish, PLAYBACK_TIMEOUT_MS);
  video.play().catch(finish);
}
