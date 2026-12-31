import { audioEnabled, setAudioEnabled } from './audioPreferences';
import { publicAssetUrl } from './publicAssetUrl';

/** Stable on revisit and reload, without spending a gameplay RNG draw. */
export function floorMusic(seed: number, depth: number) {
  return (seed ^ depth) & 1 ? 'lantern' : 'hollow';
}

/** One optional voice for the exploration route. No game command awaits playback. */
export function mountDungeonMusic(parent: HTMLElement, signal: AbortSignal) {
  const controls = document.createElement('div');
  const toggle = document.createElement('button');
  const retry = document.createElement('button');
  const status = document.createElement('span');
  toggle.type = retry.type = 'button';
  status.id = 'dungeon-music-status';
  status.setAttribute('role', 'status');
  toggle.setAttribute('aria-describedby', status.id);
  controls.append(toggle, retry, status);
  parent.append(controls);

  let enabled = audioEnabled('music');
  let track: ReturnType<typeof floorMusic> | null = null;
  let paused = false, blurred = false, activated = false;
  let audio: HTMLAudioElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstPlayed: number | undefined; // since this load, across pauses
  let failure = '', storageNotice = '';
  let generation = 0;

  function interrupted() { return paused || blurred || document.hidden; }

  function render() {
    controls.hidden = !track;
    toggle.textContent = enabled ? 'Mute music' : 'Enable music';
    toggle.setAttribute('aria-pressed', String(enabled));
    retry.textContent = failure ? 'Retry music' : 'Play music';
    const retryFocused = document.activeElement === retry;
    retry.hidden = !enabled || interrupted() || (!failure && activated);
    if (retry.hidden && retryFocused && !interrupted()) toggle.focus({preventScroll:true});
    const message = !enabled ? 'Music off' : interrupted() ? 'Music paused' : failure ||
      (!activated ? 'Interact to start music' : timer ? 'Starting music' : 'Music playing');
    const text = storageNotice ? message + '. ' + storageNotice : message;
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
          audio.src = publicAssetUrl('/audio/music/' + track + '.mp3');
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
    if (!activated && enabled && track && !interrupted() && event.isTrusted &&
        event.target instanceof Node && !controls.contains(event.target)) activate();
  };
  document.addEventListener('click', gesture, {signal});
  document.addEventListener('keydown', gesture, {signal});
  document.addEventListener('visibilitychange', sync, {signal});
  window.addEventListener('blur', () => { blurred = true; sync(); }, {signal});
  window.addEventListener('focus', () => { blurred = false; sync(); }, {signal});
  signal.addEventListener('abort', () => { stop(true); controls.remove(); }, {once:true});
  render();

  return (next: typeof track, modal: boolean) => {
    if (track === next && paused === modal) return;
    if (track !== next) {
      stop(true);
      track = next;
      failure = '';
    }
    paused = modal;
    sync();
  };
}
