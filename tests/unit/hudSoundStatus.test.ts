import { describe, expect, it } from 'vitest';
import { mountBattleSoundControls, soundStatusText } from '../../src/ui/battleSoundControls';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';
import type { BattleAudioSnapshot, BattleAudioCause } from '../../src/phaser/BattleAudio';

const snapshot=(over:Partial<BattleAudioSnapshot>={}):BattleAudioSnapshot=>({
  enabled:true,status:'ready',cause:null,load:'ready',context:'running',error:null,
  generation:1,lastToken:1,started:0,completed:0,dropped:0,active:null,recent:[],ownedSounds:0,...over});

describe('battle sound status text',()=>{
  it('renders plain labels without a reason',()=>{
    expect(soundStatusText(snapshot())).toBe('Sound on');
    expect(soundStatusText(snapshot({enabled:false,status:'muted'}))).toBe('Sound off');
    expect(soundStatusText(snapshot({status:'loading',load:'loading'}))).toBe('Loading sound');
    expect(soundStatusText(snapshot({status:'unavailable',load:'unavailable'}))).toBe('Sound unavailable');
    expect(soundStatusText(snapshot({status:'hidden'}))).toBe('Sound paused while hidden');
    expect(soundStatusText(snapshot({status:'unlocking'}))).toBe('Unlocking sound');
  });
  it('keeps the recorded failure text unchanged when an error exists',()=>{
    expect(soundStatusText(snapshot({status:'blocked',cause:'playback-timeout',error:'Sound playback timed out. Retry sound.'})))
      .toBe('Sound blocked: Sound playback timed out. Retry sound.');
    expect(soundStatusText(snapshot({status:'blocked',cause:'unlock-refused',error:'Sound unlock refused. Retry sound.'})))
      .toBe('Sound blocked: Sound unlock refused. Retry sound.');
  });
  it('names every blocked cause when no failure text is recorded',()=>{
    const reasons:Record<BattleAudioCause,string>={
      'unlock-refused':'Sound blocked: the browser refused the unlock request',
      'unlock-timeout':'Sound blocked: audio did not unlock in time',
      'unlock-locked':'Sound blocked: audio stayed locked after the unlock request',
      'playback-refused':'Sound blocked: the browser refused sound playback',
      'playback-timeout':'Sound blocked: sound playback timed out',
      'playback-failed':'Sound blocked: sound playback failed',
      'gesture-required':'Sound blocked: interact to start sound',
      'window-blurred':'Sound blocked: the window is unfocused',
      'context-suspended':'Sound blocked: the browser suspended audio',
      'media-unprimed':'Sound blocked: audio needs another unlock gesture',
    };
    for(const [cause,text] of Object.entries(reasons) as [BattleAudioCause,string][]){
      expect(soundStatusText(snapshot({status:'blocked',cause}))).toBe(text);
    }
  });
  it('retains permanent load diagnostics when enabled, not stale retry instructions',()=>{
    expect(soundStatusText(snapshot({status:'ready',cause:'context-suspended'}))).toBe('Sound on');
    expect(soundStatusText(snapshot({status:'hidden',cause:'window-blurred',error:'Sound is locked. Retry sound.'})))
      .toBe('Sound paused while hidden');
    const error='Could not load or decode battle audio.';
    expect(soundStatusText(snapshot({status:'unavailable',load:'unavailable',error}))).toBe(`Sound unavailable: ${error}`);
    expect(soundStatusText(snapshot({enabled:false,status:'unavailable',load:'unavailable',error}))).toBe('Sound off');
  });
});

const blocked=snapshot({status:'blocked',error:'Sound is locked. Retry sound.',cause:'unlock-locked'});
const unlocking=snapshot({status:'unlocking'});
const muted=snapshot({enabled:false,status:'muted',error:blocked.error});
const soundControls = (attempt:(publish:(state:BattleAudioSnapshot)=>void)=>void) => {
  const {document,body,active,ElementNode}=syntheticPartyDom();
  const tools=new ElementNode('details'), summary=new ElementNode('summary');
  tools.id='battle-overflow';tools.open=true;
  const toggle=new ElementNode('button'), retry=new ElementNode('button');
  const status=new ElementNode('p'), next=new ElementNode('button');
  tools.append(summary,toggle,retry);body.append(tools,status,next);
  // Model the native focus loss when a focused element is hidden.
  let hidden=false;
  Object.defineProperty(retry,'hidden',{get:()=>hidden,set(value:boolean) {
    hidden=value;
    if(value && active()===retry)body.focus();
  }});
  Object.defineProperty(retry,'ownerDocument',{value:document});
  let attempts=0;
  const retryButton=retry as unknown as HTMLButtonElement;
  const render=mountBattleSoundControls(toggle as unknown as HTMLButtonElement,retryButton,status as unknown as HTMLElement,
    ()=>{attempts++;attempt(render);},new AbortController().signal);
  render(blocked);
  const activate=()=>retry.dispatchEvent(new Event('click'));
  return {render,active,toggle,retry,retryButton,status,next,tools,summary,activate,attempts:()=>attempts};
};

it('keeps an enabled blocked explanation actionable but hides any stale retry instructions when muted',()=>{
  const view=soundControls(()=>{});
  expect(view.retry.hidden).toBe(false);
  expect(view.status.textContent).toBe('Sound blocked: Sound is locked. Retry sound.');
  view.render(muted);
  expect(view.retry.hidden).toBe(true);
  expect(view.status.textContent).toBe('Sound off');
  expect(view.toggle.getAttribute('aria-pressed')).toBe('false');
  view.render(blocked);
  expect(view.retry.hidden).toBe(false);
  expect(view.status.textContent).toBe('Sound blocked: Sound is locked. Retry sound.');
});

it.each(['sync','async'] as const)('preserves retry focus through %s pending/failure, then re-enables the same control',mode=>{
  const view=soundControls(publish=>{
    publish(unlocking);
    if(mode==='sync')publish(blocked);
  });
  view.retry.focus();
  view.activate();
  if(mode==='async'){
    expect(view.active()).toBe(view.retry);
    expect(view.retryButton.tabIndex).toBe(-1);
    expect(view.retry.getAttribute('aria-disabled')).toBe('true');
    expect(view.retry.textContent).toBe('Retrying sound…');
    view.activate(); // Repeated activation must not start another engine attempt.
    expect(view.attempts()).toBe(1);
    view.render(blocked);
  }
  expect(view.active()).toBe(view.retry);
  expect(view.retry.hidden).toBe(false);
  expect(view.retryButton.tabIndex).toBe(0);
  expect(view.retry.getAttribute('aria-disabled')).toBeNull();
  expect(view.retry.textContent).toBe('Retry sound');
});

it('does not expose a retry control for automatic unlock without a focused activation',()=>{
  const view=soundControls(()=>{});
  view.next.focus();
  view.render(unlocking);
  expect(view.retry.hidden).toBe(true);
  expect(view.active()).toBe(view.next);
  expect(view.status.textContent).toBe('Unlocking sound');
});

it('does not steal focus when the player tabs away before the retry resolves',()=>{
  const view=soundControls(publish=>publish(unlocking));
  view.retry.focus();view.activate();
  view.next.focus();
  view.render(blocked);
  expect(view.active()).toBe(view.next);
  expect(view.retry.hidden).toBe(false);
});

it.each([snapshot(),muted,snapshot({status:'unavailable',load:'unavailable',error:'Could not load or decode battle audio.'})])(
  'returns focus to the sound control when the focused retry disappears: $status',update=>{
    const view=soundControls(publish=>publish(unlocking));
    view.retry.focus();view.activate();
    view.render(update);
    expect(view.retry.hidden).toBe(true);
    expect(view.active()).toBe(view.toggle);
    expect(view.status.textContent).toBe(soundStatusText(update));
  });

it('does not move focus on mute after the player has already focused something else',()=>{
  const view=soundControls(publish=>publish(unlocking));
  view.retry.focus();view.activate();
  view.next.focus();
  view.render(muted);
  expect(view.active()).toBe(view.next);
  expect(view.retry.hidden).toBe(true);
});

it('uses the tools disclosure as a fallback when its sound toggle is not visible',()=>{
  const view=soundControls(publish=>publish(unlocking));
  view.retry.focus();view.activate();
  view.tools.open=false;
  view.render(snapshot());
  expect(view.active()).toBe(view.summary);
});
