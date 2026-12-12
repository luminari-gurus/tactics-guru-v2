import { describe, expect, it } from 'vitest';
import { soundStatusText } from '../../src/ui/hud';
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
      'window-blurred':'Sound blocked: the window is unfocused',
      'context-suspended':'Sound blocked: the browser suspended audio',
      'media-unprimed':'Sound blocked: audio needs another unlock gesture',
    };
    for(const [cause,text] of Object.entries(reasons) as [BattleAudioCause,string][]){
      expect(soundStatusText(snapshot({status:'blocked',cause}))).toBe(text);
    }
  });
  it('never appends a reason outside the blocked status',()=>{
    expect(soundStatusText(snapshot({status:'ready',cause:'context-suspended'}))).toBe('Sound on');
    expect(soundStatusText(snapshot({status:'hidden',cause:'window-blurred'}))).toBe('Sound paused while hidden');
  });
});