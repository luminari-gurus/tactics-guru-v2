import { HERO_PROGRESSION } from '../content/progression';
import { awardClassFeatXp } from '../domain/classFeatProgression';
import { decodeClassFeatL10PlaytestSave } from '../domain/classFeatL10PlaytestSave';
import { issueL10PlaytestCatalogProof } from '../domain/classFeatL10PlaytestScope';
import { decodeClassFeatSave } from '../domain/classFeatSaveEnvelope';
import { canonical, hashCanonical } from '../domain/contentIdentity';
import { clearedDungeonSlots, dungeonLootReward, type DungeonLoot } from '../domain/dungeon';
import { poiCell } from '../domain/exploration';
import { dispatch } from '../domain/turns';
import type { BattleState, Command } from '../domain/types';
import { hasShape } from '../domain/validation';
import { serializeBrowserDungeonWrite } from './dungeonStorage';

type Receipt=Readonly<{revision:number;digest:string;bytes:string}>;
type FixtureSlot=Readonly<{
  origin:string; encounter:Readonly<{slot:number;mapId:string;seed:number}>;
  originRevision:number; revision:number; state:BattleState; commands:readonly Command[];
  reward:Readonly<{xp:readonly number[];loot:DungeonLoot}>|null;
}>;
type Commit='committed'|'stale'|'invalid'|'unavailable';

/** Disposable CAS proof: no browser storage, restore/import, or gameplay owner.
 * One in-memory record models one atomic primary replacement. A real writer
 * needs durable revision/ownership, backup/end handling and legal contact. */
export async function createIsolatedClassFeatL10CasProof(origin:string,descriptor:unknown) {
  if (import.meta.env.DEV!==true || !hasShape(descriptor,['runId','revision','cohort','rules','catalog','checkpoint','slot']) ||
      typeof descriptor.slot!=='number') return null;
  const supplied={...descriptor}, {slot}=descriptor;
  const loaded=decodeClassFeatL10PlaytestSave(origin);
  if (loaded?.world.phase!=='ready') return null;
  const {world,party,pins}=loaded;
  const floor=world.floors[world.depth-1], plan=floor?.descriptor.encounters[slot];
  const poi=floor?.exploration.pois.find(p=>p.encounterSlot===slot);
  if (!plan || !poi || clearedDungeonSlots(floor).includes(slot) || !Number.isSafeInteger(world.revision+1)) return null;
  const ledger=decodeClassFeatSave(loaded.featText,{mode:pins.policy.mode,policy:pins.policy.progression,runId:world.id,revision:world.revision,
    party:party.map(({heroId,xp})=>({heroId,xp}))});
  if (!ledger.ok) return null;
  const proof=await issueL10PlaytestCatalogProof({kind:'isolated-l10-battle-proof',text:origin,descriptor:supplied,slot});
  if (!proof) return null;
  const {initial,catalog}=proof, encounter={slot,mapId:initial.mapId,seed:initial.seed};

  const record=(value:FixtureSlot)=>{
    const bytes=canonical(value);
    return {value,receipt:Object.freeze({revision:value.revision,digest:hashCanonical(bytes),bytes})};
  };
  // Model an already issued encounter entry. Its saved revision is not the origin's revision.
  let current=record({origin,encounter,originRevision:world.revision,revision:world.revision+1,state:initial,commands:[],reward:null});
  return {
    read:()=>current.receipt,
    commit(expected:Receipt,operation:unknown):Promise<Commit> {
      let input:unknown;
      try {input=structuredClone(operation);} catch {return Promise.resolve('invalid');}
      return new Promise(resolve=>{
        serializeBrowserDungeonWrite(()=>{
          try {
            if (expected!==current.receipt) return resolve('stale');
            const former=current.value, revision=former.revision+1;
            if (!Number.isSafeInteger(revision) || former.reward) return resolve('invalid');
            if (hasShape(input,['kind','command']) && input.kind==='command') {
              const result=dispatch(former.state,input.command,catalog);
              if (!result.ok || result.state.commandCount!==former.state.commandCount+1) return resolve('invalid');
              current=record({...former,revision,state:result.state,commands:[...former.commands,input.command as Command]});
            } else if (hasShape(input,['kind']) && input.kind==='settle-victory' && former.state.outcome==='playerWin') {
              const awards=ledger.ledgers.map(prior=>awardClassFeatXp(prior,HERO_PROGRESSION.awards[plan.selection.kind],
                former.state.units.some(u=>u.side==='player' && u.defId===prior.heroId && u.hp>0)));
              if (!awards.every(award=>award.ok)) return resolve('invalid');
              const loot=dungeonLootReward(world,floor.completed,slot,poiCell(poi,floor.descriptor.size??20));
              current=record({...former,revision,reward:{xp:awards.map(award=>award.ledger.xp),loot}});
            } else return resolve('invalid');
            resolve('committed');
          } catch {resolve('invalid');}
        },()=>resolve('unavailable'),{waitForPrimary:false});
      });
    },
  };
}
