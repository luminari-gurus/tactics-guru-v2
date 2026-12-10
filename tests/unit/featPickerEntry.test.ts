import { describe, expect, it, vi } from 'vitest';
import type { BattleDialogs } from '../../src/ui/dialogs';
import { launchFeatEntry, pendingFeatLabel, readDungeonFeatEntry, readFeatEntry,
  type FeatEntryPort, type FeatEntryProjection } from '../../src/ui/featPickerEntry';
import type { FeatPickerOffer } from '../../src/ui/featPickerState';

const boundary={mode:'local-dungeon',phase:'ready',runId:'opt-in',revision:7} as const;
const state={phase:'ready',id:boundary.runId,revision:boundary.revision,activeBattle:null} as const;
const {mode,runId,revision}=boundary;
const offer:FeatPickerOffer={mode,runId,revision,heroId:'fighter',heroLabel:'Fighter',tier:2,remaining:2,
  cards:[{id:'second-wind',label:'Second Wind',tier:2,effect:'Recover HP.',kind:'Active',timing:'On your turn'}]};
const mage:FeatPickerOffer={...offer,heroId:'mage',heroLabel:'Mage',remaining:1,
  cards:[{id:'shield',label:'Shield',tier:2,effect:'Gain protection.',kind:'Active',timing:'On your turn'}]};
function setup(offers=[offer,mage]){
  let projected:FeatEntryProjection|null={...boundary,kind:'opt-in-local-feats',offers};
  const port:FeatEntryPort={read:vi.fn(()=>projected),open:vi.fn()};
  const replace=(next:typeof projected)=>{projected=next;};
  const dialogs={showChoices:vi.fn<BattleDialogs['showChoices']>()};
  return {port,dialogs,replace};
}

describe('trusted resting feat entry',()=>{
  it('is absent without a host port and does not read during battle, defeat, or ranked ownership',()=>{
    const {port}=setup();
    const ownsRanked=vi.fn(()=>false);
    expect(readDungeonFeatEntry(undefined,state,ownsRanked)).toBeNull();
    expect(ownsRanked).not.toHaveBeenCalled();
    for(const s of [{...state,phase:'battle'},{...state,phase:'defeat'},{...state,activeBattle:{}}])
      expect(readDungeonFeatEntry(port,s,ownsRanked)).toBeNull();
    expect(readDungeonFeatEntry(port,state,()=>true)).toBeNull();
    expect(port.read).not.toHaveBeenCalled();
  });

  it('scopes each ledger offer to this exact run, revision and safe phase',()=>{
    const {port}=setup([offer,{...mage,cards:[]}]);
    expect(readDungeonFeatEntry(port,state,()=>false)).toEqual({pending:2,offers:[offer]});
    expect(readDungeonFeatEntry(port,{...state,phase:'reward'},()=>false)).toBeNull();
    expect(readDungeonFeatEntry(port,{...state,revision:8},()=>false)).toBeNull();
    expect(readDungeonFeatEntry(port,{...state,id:'other'},()=>false)).toBeNull();
    expect(readFeatEntry(port,{...boundary,mode:'short-run'})).toBeNull();
    expect(readFeatEntry(setup([]).port,boundary)).toBeNull();
    expect(readFeatEntry(setup([{...offer,cards:[]}]).port,boundary)).toBeNull();
    expect(readFeatEntry(setup([{...offer,remaining:0}]).port,boundary)).toBeNull();
    expect(readFeatEntry(setup([{...offer,cards:[{...offer.cards[0],tier:4}]}]).port,boundary)).toBeNull();
    expect(readFeatEntry(setup([offer,{...offer,tier:4}]).port,boundary)).toBeNull();
  });

  it('rejects ambiguous card IDs and impossible pending counts before they reach the picker',()=>{
    const duplicated={...offer,cards:[offer.cards[0],{...offer.cards[0],label:'Different displayed feat'}]};
    const emptyId={...offer,cards:[{...offer.cards[0],id:''}]};
    for(const bad of [duplicated,emptyId,{...offer,tier:20,remaining:2}])
      expect(readFeatEntry(setup([bad]).port,boundary)).toBeNull();
    const valid={...offer,tier:20,remaining:1};
    expect(readFeatEntry(setup([valid]).port,boundary)).toEqual({pending:1,offers:[valid]});
    const short={...boundary,mode:'short-run',phase:'preparation'} as const;
    const f=setup();
    for(const bad of [{...offer,remaining:2},{...offer,tier:4,remaining:1}]){
      f.replace({...short,kind:'opt-in-local-feats',offers:[{...bad,mode:short.mode}]});
      expect(readFeatEntry(f.port,short)).toBeNull();
    }
  });

  it('opens the same grouped optional Party/reward UI and re-reads before choosing a hero',()=>{
    const f=setup(), resolve=vi.fn(()=>null);
    let current=boundary as {mode:'local-dungeon';phase:'ready'|'reward';runId:string;revision:number};
    const latest=()=>readFeatEntry(f.port,current);
    launchFeatEntry(f.dialogs,f.port,latest,resolve);
    expect(latest()?.pending).toBe(3);
    expect(pendingFeatLabel(3)).toBe('3 pending feat picks');
    const first=f.dialogs.showChoices.mock.lastCall;
    expect(first?.[0]).toBe('Choose feats');
    expect(first?.[2].map(c=>[c.id,c.label,c.keepOpen??false])).toEqual([
      ['feat-entry-fighter','Fighter: 2 pending feat picks',true],['feat-entry-mage','Mage: 1 pending feat pick',true],
      ['feat-entry-close','Not now',false],
    ]);
    expect(f.port.open).not.toHaveBeenCalled();

    current={...current,revision:8,phase:'reward'};
    const revised={...mage,revision:8};
    f.replace({...current,kind:'opt-in-local-feats',offers:[revised]});
    first?.[2][1].run();
    expect(f.port.open).toHaveBeenCalledExactlyOnceWith(revised,resolve);
    first?.[2][0].run();
    expect(f.port.open).toHaveBeenCalledOnce();
    expect(f.dialogs.showChoices.mock.lastCall?.[0]).toBe('Feat picks unavailable');
    expect(f.dialogs.showChoices.mock.lastCall?.[4]?.returnFocus).toBe(resolve);
  });

  it('lets the character sheet bypass the hero chooser but not refreshed eligibility',()=>{
    const {dialogs,port}=setup();
    let node:HTMLElement|null=null;
    const resolve=()=>node;
    launchFeatEntry(dialogs,port,()=>readFeatEntry(port,boundary),resolve,'fighter');
    expect(dialogs.showChoices).not.toHaveBeenCalled();
    expect(port.open).toHaveBeenCalledExactlyOnceWith(offer,resolve);
    node={} as HTMLElement;
    const passed=vi.mocked(port.open).mock.lastCall?.[1];
    expect(passed?.()).toBe(node);
    launchFeatEntry(dialogs,port,()=>null,resolve,'fighter');
    expect(dialogs.showChoices).toHaveBeenCalledOnce();
    expect(port.open).toHaveBeenCalledOnce();
  });
});
