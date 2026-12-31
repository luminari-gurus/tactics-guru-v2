import type { battleMusic } from '../phaser/battleMusic';
import { audioEnabled, setAudioEnabled } from './audioPreferences';

// Kept only for this document. Every new media element can still be refused.
let activated = false;

type Track = `music/${ReturnType<typeof floorMusic>}` | `themes/${'menu' | NonNullable<ReturnType<typeof battleMusic>>}`;

/** Stable on revisit and reload, without spending a gameplay RNG draw. */
export function floorMusic(seed: number, depth: number) {
  return (seed ^ depth) & 1 ? 'lantern' : 'hollow';
}

/** A surface owns its controls and releases its voice before handing off. */
export function mountMusic(parent: HTMLElement, signal: AbortSignal, surface: 'menu' | 'dungeon' | 'battle') {
  const controls = document.createElement('div');
  const toggle = document.createElement('button');
  const retry = document.createElement('button');
  const status = document.createElement('span');
  toggle.type = retry.type = 'button';
  controls.className = 'music-controls';
  status.id = surface + '-music-status';
  status.setAttribute('role', 'status');
  toggle.setAttribute('aria-describedby', status.id);
  retry.setAttribute('aria-describedby', status.id);
  controls.append(toggle, retry, status);
  parent.append(controls);

  let enabled = audioEnabled('music');
  let track: Track | null = null;
  let paused = false, blurred = false, away = false;
  let audio: HTMLAudioElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstPlayed: number | undefined; // since this load, across pauses
  let failure = '', storageNotice = '';
  let generation = 0;

  function interrupted() { return paused || blurred || away || document.hidden; }

  function render() {
    controls.hidden = !track;
    toggle.textContent = enabled ? 'Mute music' : 'Enable music';
    toggle.setAttribute('aria-pressed', String(enabled));
    retry.textContent = failure ? 'Retry music' : 'Play music';
    const retryFocused = document.activeElement === retry;
    retry.hidden = !enabled || (surface !== 'menu' && interrupted()) || (!failure && activated);
    // Keep the title compact. Settings can mute before the first play.
    toggle.hidden = surface === 'menu' && enabled && !activated;
    if (retry.hidden && retryFocused && !interrupted()) toggle.focus({preventScroll:true});
    const message = !enabled ? 'Music off' : interrupted() ? 'Music paused' : failure ||
      (!activated ? 'Interact to start music' : timer ? 'Starting music' : 'Music playing');
    const text = storageNotice ? message + '. ' + storageNotice : message;
    if (surface === 'menu') status.classList.toggle('music-notice', Boolean(storageNotice || failure));
    if (status.textContent !== text) status.textContent = text;
  }

  function stop(release: boolean) {
    generation++;
    clearTimeout(timer);
    timer = undefined;
    if (!audio) return;
    audio.onpause = null;
    audio.onerror = unavailable;
    audio.pause();
    if (release) {
      audio.onerror = null;
      audio.removeAttribute('src');
      audio.load();
      audio.remove();
      audio = undefined;
    }
  }

  function fail(message: string) {
    failure = message;
    stop(true);
    render();
  }

  function unavailable() { fail('Music unavailable'); }

  function start(voice: HTMLAudioElement) {
    const attempt = ++generation;
    timer = setTimeout(() => fail('Music timed out'), 6500);
    void voice.play().then(() => {
      if (generation !== attempt) return;
      clearTimeout(timer);
      timer = undefined;
      const began = firstPlayed ??= performance.now();
      voice.onpause = () => { if (voice.paused && !interrupted()) fail('Music interrupted'); };
      // WebKit repeats a long loop with a byte-range request. A host that sends
      // the whole file instead ends playback, so load the same track again.
      // A track that fails soon after starting is broken, not repeating.
      voice.onerror = () => {
        if (performance.now() - began < 3000) return unavailable();
        voice.onpause = null;
        voice.onerror = unavailable;
        firstPlayed = undefined;
        voice.load();
        start(voice);
      };
      render();
    }, error => {
      if (generation === attempt) fail(error?.name === 'NotAllowedError' ? 'Music blocked by browser' : 'Music unavailable');
    });
  }

  function sync() {
    if (signal.aborted) return;
    if (!enabled || !track || !activated || interrupted() || failure) {
      stop(!enabled || !track);
    } else if (!audio || (audio.paused && !timer)) {
      try {
        if (!audio) {
          audio = document.createElement('audio');
          audio.loop = true;
          firstPlayed = undefined;
          audio.onerror = unavailable;
          audio.src = import.meta.env.BASE_URL + 'audio/' + track + '.mp3';
          controls.append(audio);
        }
        start(audio);
      } catch { unavailable(); }
    }
    render();
  }

  function activate() {
    activated = true;
    failure = '';
    sync();
  }
  toggle.onclick = () => {
    enabled = !enabled;
    storageNotice = setAudioEnabled('music', enabled);
    activate();
  };
  retry.onclick = activate;
  const gesture = (event: Event) => {
    // Menu navigation should never start a track just before unloading.
    if (surface === 'menu' && (event.type !== 'click' || !(event.target instanceof Element) ||
        !parent.contains(event.target) || event.target.closest('button, a, nav'))) return;
    if (!activated && enabled && track && !interrupted() && event.isTrusted &&
        event.target instanceof Node && !controls.contains(event.target)) activate();
  };
  function refreshPreference() {
    enabled = audioEnabled('music');
    failure = storageNotice = '';
    sync();
  }
  window.addEventListener('pagehide', () => { away = true; stop(true); }, {signal});
  window.addEventListener('pageshow', event => {
    if (event.persisted) { away = blurred = false; refreshPreference(); }
  }, {signal});
  // Touch controls on the board may consume the synthetic click.
  if (surface === 'battle') document.addEventListener('pointerup', event => {
    if (event.target instanceof HTMLCanvasElement) gesture(event);
  }, {capture:true, signal});
  document.addEventListener('click', gesture, {signal});
  document.addEventListener('keydown', gesture, {signal});
  document.addEventListener('visibilitychange', sync, {signal});
  window.addEventListener('blur', () => { blurred = true; sync(); }, {signal});
  window.addEventListener('focus', () => { blurred = false; sync(); }, {signal});
  signal.addEventListener('abort', () => { stop(true); controls.remove(); }, {once:true});
  render();

  function select(next: Track | null, modal = false) {
    if (track === next && paused === modal) return;
    if (track !== next) {
      stop(true);
      track = next;
      enabled = audioEnabled('music');
      failure = storageNotice = '';
    }
    paused = modal;
    sync();
  }

  return { select, preferenceChanged() {
    activated = true;
    refreshPreference();
  } };
}
