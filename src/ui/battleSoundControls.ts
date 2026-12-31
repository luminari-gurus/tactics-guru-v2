import type { BattleAudioSnapshot, BattleAudioCause } from '../phaser/BattleAudio';

const soundStatusLabels:Record<BattleAudioSnapshot['status'],string>={muted:'Sound off',loading:'Loading sound',unavailable:'Sound unavailable',hidden:'Sound paused while hidden',unlocking:'Unlocking sound',blocked:'Sound blocked',ready:'Sound on'};
const soundCauseReasons:Record<BattleAudioCause,string>={
  'unlock-refused':'the browser refused the unlock request',
  'unlock-timeout':'audio did not unlock in time',
  'unlock-locked':'audio stayed locked after the unlock request',
  'playback-refused':'the browser refused sound playback',
  'playback-timeout':'sound playback timed out',
  'playback-failed':'sound playback failed',
  'gesture-required':'interact to start sound',
  'window-blurred':'the window is unfocused',
  'context-suspended':'the browser suspended audio',
  'media-unprimed':'audio needs another unlock gesture',
};
/** Show recorded failure detail only while that state is relevant. */
export function soundStatusText(snapshot:BattleAudioSnapshot):string {
  if(!snapshot.enabled || snapshot.status==='muted')return soundStatusLabels.muted;
  const label=soundStatusLabels[snapshot.status];
  if(snapshot.error && (snapshot.status==='blocked' || snapshot.status==='unavailable')) return `${label}: ${snapshot.error}`;
  return snapshot.status==='blocked'&&snapshot.cause?`${label}: ${soundCauseReasons[snapshot.cause]}`:label;
}
export function mountBattleSoundControls(
  toggle: HTMLButtonElement, retry: HTMLButtonElement, status: HTMLElement,
  retrySound: () => void, signal: AbortSignal,
) {
  const doc=retry.ownerDocument;
  let holdRetryFocus=false;
  retry.addEventListener('click',()=>{
    if(retry.hidden || retry.getAttribute('aria-disabled')==='true')return;
    holdRetryFocus=doc.activeElement===retry;
    retrySound(); // Stay in the activation handler for the browser audio gesture.
  },{signal});
  return (snapshot: BattleAudioSnapshot) => {
    const enabled=snapshot.enabled && snapshot.status!=='muted';
    const focused=doc.activeElement===retry;
    const waiting=enabled && snapshot.status==='unlocking' && holdRetryFocus && focused;
    const blocked=enabled && snapshot.status==='blocked';
    if(!waiting)holdRetryFocus=false;
    toggle.textContent=enabled?'Mute effects':'Enable effects';
    toggle.setAttribute('aria-pressed',String(enabled));
    // Hiding the active control during unlock sends keyboard focus to body.
    // Keep this same node focused, but don't leave it tabbable or actionable.
    retry.hidden=!blocked && !waiting;
    retry.tabIndex=waiting?-1:0;
    retry.textContent=waiting?'Retrying sound…':'Retry sound';
    if(waiting)retry.setAttribute('aria-disabled','true');
    else retry.removeAttribute('aria-disabled');
    const message=soundStatusText(snapshot);
    if(status.textContent!==message)status.textContent=message;
    if(retry.hidden && focused && !doc.hidden){
      const tools=toggle.closest<HTMLDetailsElement>('#battle-overflow');
      const fallback=tools && !tools.open?tools.querySelector<HTMLElement>(':scope > summary'):toggle;
      fallback?.focus({preventScroll:true});
    }
  };
}
