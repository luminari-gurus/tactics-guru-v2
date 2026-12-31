import type Phaser from 'phaser';
import type { ContentCatalog } from '../content/types';
import type { BattleEvent } from '../domain/types';
import { battleCues, BATTLE_CUES, type BattleCue } from '../audio/battleCues';
import { publicAssetUrl } from '../ui/publicAssetUrl';

export const REQUEST_TIMEOUT_MS = 5000;
export const LOAD_TIMEOUT_MS = 6500;
export const UNLOCK_TIMEOUT_MS = 2000;
const PLAY_GRACE_MS = 500;
type Timer = ReturnType<typeof setTimeout>;
type Host = Pick<Phaser.Scene, 'sound'|'cache'|'game'|'time'>;
/** Why audio is blocked: a recorded failure or a derived browser-block state. */
export type BattleAudioCause =
  | 'unlock-refused'|'unlock-timeout'|'unlock-locked'
  | 'playback-refused'|'playback-timeout'|'playback-failed'
  | 'gesture-required'|'window-blurred'|'context-suspended'|'media-unprimed';
export interface BattleAudioSnapshot {
  enabled: boolean; status: 'muted'|'loading'|'unavailable'|'hidden'|'unlocking'|'blocked'|'ready';
  cause: BattleAudioCause|null;
  load: 'loading'|'ready'|'unavailable'; context: string; error: string|null;
  generation: number; lastToken: number; started: number; completed: number; dropped: number;
  active: BattleCue|null; recent: BattleCue[]; ownedSounds: number;
}

/** Disposable presentation consumer. No callback can dispatch or complete a battle command. */
export class BattleAudio {
  private live = true;
  private enabled: boolean;
  private blurred = false;
  private needsGesture: boolean;
  private load: BattleAudioSnapshot['load'] = 'loading';
  private error: string|null = null;
  private errorCause: BattleAudioCause|null = null;
  private generation = 0;
  private attempt = 0;
  private lastToken = 0;
  private started = 0;
  private completed = 0;
  private dropped = 0;
  private recent: BattleCue[] = [];
  private queue: BattleCue[] = [];
  private active: BattleCue|null = null;
  private sounds = new Map<BattleCue, Phaser.Sound.BaseSound>();
  private completion: (()=>void)|undefined;
  private removeMediaCompletion?: ()=>void;
  private playTimer?: Phaser.Time.TimerEvent;
  private unlockTimer?: Timer;
  private loadTimer?: Timer;
  private requests = new Map<AbortController, Timer>();
  private media = new Map<string, {tag: HTMLAudioElement; cleanup: ()=>void; primed: boolean}>();
  private readonly priorPauseOnBlur?: boolean;

  constructor(private readonly host: Host, private readonly catalog: ContentCatalog, enabled: boolean,
    private readonly changed: (snapshot: BattleAudioSnapshot)=>void) {
    this.enabled = enabled;
    // A restored preference is not permission to play during a cold battle resume.
    this.needsGesture = enabled && !navigator.userActivation?.hasBeenActive;
    if(this.needsGesture) {
      document.addEventListener('click', this.firstGesture);
      document.addEventListener('keydown', this.firstGesture);
    }
    if(!this.context()) {
      // HTML5's automatic focus resume ignores stop(), so this adapter owns blur for its lifetime.
      this.priorPauseOnBlur=host.sound.pauseOnBlur;host.sound.pauseOnBlur=false;
    }
    this.context()?.addEventListener('statechange', this.onContext);
    host.sound.on('unlocked', this.onContext);
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('focus', this.onFocus);
    void this.loadCues();
  }

  private context(): AudioContext|null { return 'context' in this.host.sound ? this.host.sound.context : null; }
  // Phaser can retain its initial Web Audio lock after a rejected body-gesture attempt.
  // The live context is authoritative; only HTML5 needs the manager's lock flag.
  private contextState(): string { return this.context()?.state ?? (this.host.sound.locked ? 'locked' : 'running'); }
  snapshot(): BattleAudioSnapshot {
    const context = this.contextState();
    const status = this.load === 'unavailable' ? 'unavailable' : !this.enabled ? 'muted' : document.hidden ? 'hidden'
      : this.unlockTimer ? 'unlocking' : this.error || this.needsGesture || this.blurred || context !== 'running' ? 'blocked'
      : this.load === 'loading' ? 'loading' : [...this.media.values()].some(media=>!media.primed) ? 'blocked' : 'ready';
    // A recorded failure names its own cause; otherwise the blocked branch reports the
    // derived browser block so Retry sound can explain an error-less suspension.
    const cause = status !== 'blocked' ? null : this.errorCause
      ?? (this.needsGesture ? 'gesture-required' : this.blurred ? 'window-blurred' : context !== 'running' ? 'context-suspended' : 'media-unprimed');
    return {enabled:this.enabled,status,cause,load:this.load,context,error:this.error,generation:this.generation,lastToken:this.lastToken,
      started:this.started,completed:this.completed,dropped:this.dropped,active:this.active,recent:[...this.recent],ownedSounds:this.sounds.size};
  }
  private notify() { if(this.live) this.changed(this.snapshot()); }
  private eligible() { return this.live && this.snapshot().status === 'ready'; }

  present(token: number, events: readonly BattleEvent[]): void {
    if (!this.live || token <= this.lastToken) return;
    this.lastToken = token; // Suppression consumes the batch permanently.
    this.stop();
    const cues = battleCues(events, this.catalog);
    if (!this.eligible()) { this.dropped += cues.length; this.notify(); return; }
    this.queue = cues;
    this.next(this.generation);
  }
  setEnabled(enabled: boolean): void {
    if (!this.live) return;
    this.enabled = enabled;
    this.clearGesture();
    this.cancelUnlock(); this.stop();
    if (enabled) this.unlock(); else this.notify();
  }
  private readonly firstGesture = (event: Event) => {
    // A native button's click owns activation; don't move Retry focus on keydown.
    if(event.type==='keydown' && event.target instanceof HTMLButtonElement) return;
    if(event.isTrusted && this.needsGesture) this.unlock();
  };
  private clearGesture() {
    if(!this.needsGesture) return;
    this.needsGesture=false;
    document.removeEventListener('click', this.firstGesture);
    document.removeEventListener('keydown', this.firstGesture);
  }
  /** Called directly in the DOM activation handler, before any await. */
  unlock(): void {
    if (!this.live || !this.enabled || document.hidden || this.blurred || this.load === 'unavailable') return;
    this.clearGesture();
    this.cancelUnlock(); this.stop(); this.error = null; this.errorCause = null;
    const attempt = this.attempt;
    this.unlockTimer = setTimeout(()=>{
      if (!this.live || attempt !== this.attempt) return;
      this.cancelUnlock(); this.block('Sound unlock timed out. Retry sound.', 'unlock-timeout');
    }, UNLOCK_TIMEOUT_MS);
    try {
      const context = this.context();
      // Owned media bypasses Phaser's loader, which normally refreshes its HTML5 lock.
      if (!context) this.host.sound.unlock();
      // HTML5 media is primed silently inside the gesture; never queue a historical cue.
      const resumed = context ? context.resume() : Promise.all([...this.media.values()].map(media=>{
        const {tag}=media;
        tag.muted = true;
        return tag.play().then(()=>{
          if(!this.live || attempt !== this.attempt) return;
          tag.pause();tag.currentTime=0;tag.muted=false;
          media.primed=true;
        });
      }));
      void resumed.then(()=>{
        if (!this.live || attempt !== this.attempt) return;
        this.cancelUnlock();
        if (this.contextState() !== 'running') this.block('Sound is locked. Retry sound.', 'unlock-locked');
        else this.notify();
      }, ()=>{
        if (!this.live || attempt !== this.attempt) return;
        this.cancelUnlock(); this.block('Sound unlock refused. Retry sound.', 'unlock-refused');
      });
    } catch { this.cancelUnlock(); this.block('Sound unlock refused. Retry sound.', 'unlock-refused'); }
    this.notify();
  }
  private cancelUnlock() {
    this.attempt++; clearTimeout(this.unlockTimer); this.unlockTimer=undefined;
    for(const {tag} of this.media.values()) { tag.pause(); tag.muted=false; }
  }
  private block(message: string, cause: BattleAudioCause) { this.error=message; this.errorCause=cause; this.stop(); this.notify(); }
  private readonly onVisibility = () => {
    if(document.hidden) { this.cancelUnlock(); this.stop(); }
    else this.recover();
    this.notify();
  };
  private readonly onContext = () => {
    if(this.contextState() !== 'running') this.stop();
    this.recover();
    this.notify(); // Visibility/running transitions never drain a queue.
  };
  private readonly onBlur = () => { this.blurred=true;this.cancelUnlock();this.stop();this.notify(); };
  private readonly onFocus = () => { this.blurred=false;this.recover();this.notify(); };
  private recover() {
    // One bounded automatic attempt; refusal/timeout requires an explicit retry gesture.
    if(!this.needsGesture && this.context() && this.contextState() !== 'running' && !this.error && !this.unlockTimer) this.unlock();
  }
  private clearActive() {
    this.playTimer?.remove();this.playTimer=undefined;
    this.removeMediaCompletion?.();this.removeMediaCompletion=undefined;
    if(this.active) {
      const sound=this.sounds.get(this.active);
      if(this.completion) sound?.off('complete',this.completion);
      try { sound?.stop(); } catch { /* A failed sound must not prevent teardown. */ }
    }
    this.active=null; this.completion=undefined;
  }
  private stop() {
    this.generation++;this.dropped+=this.queue.length;this.queue=[];this.clearActive();
  }
  private next(generation: number) {
    if(generation !== this.generation || !this.eligible()) return;
    const cue=this.queue.shift(); if(!cue) {this.notify();return;}
    try {
      let sound=this.sounds.get(cue);
      if(!sound) {sound=this.host.sound.add(BATTLE_CUES[cue].key);this.sounds.set(cue,sound);}
      this.active=cue;
      const complete=()=>{
        if(!this.live || generation !== this.generation || this.completion !== complete) return;
        this.completed++;this.clearActive();this.next(generation);
      };
      this.completion=complete;
      sound.once('complete',this.completion);
      const tag=this.media.get(BATTLE_CUES[cue].key)?.tag;
      if(tag) {
        // Phaser polls HTML5 completion on render frames; media can finish between them.
        // A queued end event from a previous use must not complete a restarted tag.
        const ended=()=>{if(tag.ended)complete();};
        tag.addEventListener('ended',ended);
        this.removeMediaCompletion=()=>tag.removeEventListener('ended',ended);
      }
      if(!sound.play({volume:0.5})) {this.block('Sound playback refused. Retry sound.', 'playback-refused');return;}
      this.started++;this.recent.push(cue);this.recent=this.recent.slice(-32);
      // Scene clock on purpose: completion is polled by the sound manager on game steps, so the
      // watchdog must stop with the frames too. A wall-clock timer turns stalled frames into
      // false timeouts on short cues; the decoded buffer's real duration bounds the wait.
      const actualMs=Math.max(sound.duration*1000,BATTLE_CUES[cue].durationMs);
      this.playTimer=this.host.time.delayedCall(actualMs+PLAY_GRACE_MS,()=>{
        this.playTimer=undefined;
        if(this.live && generation === this.generation) this.block('Sound playback timed out. Retry sound.', 'playback-timeout');
      });
      this.notify();
    } catch {this.block('Sound playback failed. Retry sound.', 'playback-failed');}
  }

  private async loadCues() {
    const device=this.host.game.device.audio;
    if(this.host.game.config.audio.noAudio || !device.mp3 || (!device.webAudio && !device.audioData)) {
      this.loadFailed('Audio is not supported in this browser.');return;
    }
    const pending=Object.values(BATTLE_CUES).filter(c=>!this.host.cache.audio.exists(c.key));
    this.loadTimer=setTimeout(()=>this.loadFailed('Audio loading or decoding timed out.'),LOAD_TIMEOUT_MS);
    this.notify();
    try {
      const decoded=await Promise.all(pending.map(async cue=>{
        const url=publicAssetUrl(cue.url);
        const context=this.context();
        // Native players can support HTTP MP3s while rejecting blob URLs.
        // Let the tag own its request so each cue has only one load path.
        if(!context) return {key:cue.key,data:await this.prepareMedia(cue.key,url)};
        const request=new AbortController();
        this.requests.set(request,setTimeout(()=>this.loadFailed('Audio request timed out.'),REQUEST_TIMEOUT_MS));
        let bytes: ArrayBuffer;
        try {
          const response=await fetch(url,{signal:request.signal});
          if(!response.ok) throw Error('Missing audio');
          bytes=await response.arrayBuffer();
        } finally {clearTimeout(this.requests.get(request));this.requests.delete(request);}
        if(!this.live || this.load !== 'loading') return null;
        return {key:cue.key,data:await context.decodeAudioData(bytes)};
      }));
      if(!this.live || this.load !== 'loading') return;
      for(const value of decoded) if(value) this.host.cache.audio.add(value.key,value.data);
      this.load='ready';clearTimeout(this.loadTimer);this.loadTimer=undefined;this.recover();this.notify();
    } catch {this.loadFailed('Could not load or decode battle audio.');}
  }
  private prepareMedia(key: string, url: string): Promise<HTMLAudioElement[]> {
    return new Promise((resolve,reject)=>{
      const tag=new Audio();
      const timer=setTimeout(()=>this.loadFailed('Audio request timed out.'),REQUEST_TIMEOUT_MS);
      const cleanup=()=>{clearTimeout(timer);tag.oncanplaythrough=null;tag.onerror=null;};
      this.media.set(key,{tag,cleanup,primed:false});
      tag.oncanplaythrough=()=>{cleanup();resolve([tag]);};
      tag.onerror=()=>{cleanup();reject(Error('Unsupported media'));};
      tag.preload='auto';tag.dataset.locked='false';tag.dataset.used='false';tag.src=url;tag.load();
    });
  }
  private abortRequests() {
    clearTimeout(this.loadTimer);this.loadTimer=undefined;
    for(const [request,timer] of this.requests) {clearTimeout(timer);request.abort();}
    this.requests.clear();
  }
  private releaseMedia() {
    for(const [key,{tag,cleanup}] of this.media) {
      cleanup();tag.pause();tag.removeAttribute('src');tag.load();
      this.host.cache.audio.remove(key);
    }
    this.media.clear();
  }
  private loadFailed(message: string) {
    if(!this.live || this.load !== 'loading') return;
    this.load='unavailable';this.error=message;this.abortRequests();this.cancelUnlock();this.stop();this.releaseMedia();this.notify();
  }
  destroy(): void {
    if(!this.live) return;
    this.live=false;this.clearGesture();this.cancelUnlock();this.stop();this.abortRequests();
    this.context()?.removeEventListener('statechange',this.onContext);
    this.host.sound.off('unlocked',this.onContext);
    document.removeEventListener('visibilitychange',this.onVisibility);
    window.removeEventListener('blur',this.onBlur);
    window.removeEventListener('focus',this.onFocus);
    if(this.priorPauseOnBlur !== undefined) this.host.sound.pauseOnBlur=this.priorPauseOnBlur;
    for(const sound of this.sounds.values()) {try {sound.destroy();} catch { /* Continue releasing other owned sounds. */ }}
    this.sounds.clear();this.releaseMedia();
  }
}
