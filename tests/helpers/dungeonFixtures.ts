import { encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { freshRunStats } from '../../src/domain/runStats';
import { currentSight, freshExploration, movableExploration, neighbors, poiCell, reveal, visit } from '../../src/domain/exploration';
import { freshDungeon, freshLocalDungeon, localDungeonRules, floorDescriptor, FloorCache, floorMap, dungeonOffer, dungeonLootReward, readDungeon, startDungeonBattle, dungeonBattle, acceptDungeonBattle, dungeonItem, dungeonBoundary, travelDungeon, stepDungeon, clearedDungeonSlots, dungeonGatherNodes, DUNGEON_GATHERING, DUNGEON_GEAR_RARITY, DUNGEON_MATERIAL_LOOT, type DungeonState, type DungeonResult, type DungeonItemCommand } from '../../src/domain/dungeon';
import { BattleSession } from '../../src/app/BattleSession';
import { playerDecision, fighterDecision, rangerDecision, mageDecision } from './playerPolicy';
import type { Command, ReplayCommand } from '../../src/domain/types';
import { dispatch } from '../../src/domain/turns';
import { rollDie } from '../../src/domain/rng';
import { previewAbility } from '../../src/domain/combat';
import { progressHero } from '../../src/domain/progression';
import type { ContentCatalog } from '../../src/content/types';
function witnessCommands(commands:readonly ReplayCommand[]):readonly Command[] {
  if(commands.some(command=>command.type==='undoMove')) throw Error('Unexpected undo in witness history');
  return commands.filter((command):command is Command=>command.type!=='undoMove');
}
import { DUNGEON_ENCOUNTER_POLICY, LEGACY_ENCOUNTER_POLICY, type DungeonEncounterPolicy } from '../../src/domain/dungeonEncounters';
import { legacyDungeonIdentity, priorDungeonIdentity } from '../../src/content/dungeon';
import { classGearCatalog } from '../../src/content/items';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { dungeonContent } from '../../src/content/dungeon';
export function coldDungeonHistory() {
  const base = freshDungeon('cold-browser', 13);
  const depth = 250;
  const cache = new FloorCache(1);
  const floors = Array.from({ length: depth }, (_, index) => {
    const descriptor = floorDescriptor(base.seed, index + 1, cache);
    return {
      descriptor, completed: index + 1 === depth ? 0 : 3, position: descriptor.upstairs,
      exploration: freshExploration(descriptor.seed, descriptor.upstairs, floorMap(descriptor, cache)),
    };
  });
  const state = { ...base, depth, floors };
  const encoded = encodeDungeon(state);
  if (!encoded.ok) throw Error(encoded.reason);
  return { state, text: encoded.text };
}

/** Rebuild the terrain memory that the through-wall discovery rule would have saved. */
export function withLegacySight(state: DungeonState): DungeonState {
  const floors = state.floors.map(floor => {
    const { sightVersion, ...exploration } = floor.exploration;
    const { width, height } = floorMap(floor.descriptor);
    const revealed = [...new Set(exploration.visited.flatMap(cell => reveal(cell, width, height)))].sort((a, b) => a - b);
    return { ...floor, exploration: { ...exploration, revealed } };
  });
  return { ...state, floors };
}
/** Exact previous wire shapes, only from the fixed/unscaled policy they actually supported. */
export function priorDungeonPayload(s: DungeonState, format: 1 | 2) {
  if (s.encounterPolicy !== LEGACY_ENCOUNTER_POLICY) throw Error('Prior fixtures must use legacy opponents');
  const { encounterPolicy, ...state } = format === 2 ? withLegacySight(s) : s;
  return { ...state, party: s.party.map(({heroId,hp})=>({heroId,hp})), floors: state.floors.map(f => {
    const { encounters, ...descriptor } = f.descriptor;
    return format === 1 ? { descriptor, position: f.position === descriptor.downstairs ? f.position : descriptor.upstairs, completed: f.completed } : { ...f, descriptor };
  }) };
}
export function priorDungeonEnvelope(s: DungeonState, format: 1 | 2) {
  const body = { kind: 'tactics-guru:dungeon', format, identity: format === 1 ? legacyDungeonIdentity : priorDungeonIdentity, payload: priorDungeonPayload(s, format) };
  return canonical({ ...body, digest: hashJson(body) });
}
export const checkedDungeon = (r: DungeonResult) => { if(!r.ok)throw Error(r.reason);return r.state; };
/** Legal pure-domain play fixture, not a claim that all preceding turns used browser input. */
export function dungeonVictoryBoundary(seed: number, slot = 0, groundLoot = false, initial = freshDungeon('dungeon-browser-fixture',seed)) {
  let dungeon=initial;
  const histories: unknown[]=[];
  for(let index=0;index<=slot;index++) {
    if (groundLoot) {
      const floor = dungeon.floors[dungeon.depth - 1], map = floorMap(floor.descriptor), target = poiCell(floor.exploration.pois[index], map.width);
      const origin = neighbors(target, map.width, map.height).find(cell => map.cells[cell] &&
        !floor.exploration.pois.some(poi => !clearedDungeonSlots(floor).includes(poi.encounterSlot) && poiCell(poi, map.width) === cell));
      if (origin === undefined) throw Error('No legal ground-loot encounter approach');
      dungeon = atCell(dungeon, origin);
      dungeon = checkedDungeon(stepDungeon(dungeon, { id: dungeon.id, depth: dungeon.depth, revision: dungeon.revision, destination: target }));
    } else dungeon=checkedDungeon(startDungeonBattle(atEncounter(dungeon)));
    const built=dungeonBattle(dungeon)!;
    const battle=new BattleSession(built.catalog,dungeon.activeBattle!,dungeon.activeBattle!.seed,undefined,true,built.battlefield);
    let last: { snapshot: DungeonState; command: Command }|null=null;
    for(let step=0;step<500&&battle.state.outcome==='ongoing';step++) {
      if(battle.phase==='enemy'){const p=battle.nextEnemy();if(!p)throw Error('enemy stalled');battle.finishPresentation(p.token);continue;}
      const command=playerDecision(battle.state,built.catalog);
      const before=battle.state;
      if(!battle.prepare(command).ok)throw Error('policy rejected');
      const p=battle.confirm();if(!p)throw Error('policy failed');
      if(p.after.outcome==='playerWin')last={snapshot:{...dungeon,activeBattle:before},command};
      battle.finishPresentation(p.token);
    }
    if(battle.state.outcome!=='playerWin'||!last)return null;
    histories.push({ replay: battle.replay, entry: dungeon });
    if(index===slot)return {...last,histories};
    dungeon=checkedDungeon(acceptDungeonBattle(dungeon,battle.state));
    if (dungeon.offer) {
      const offer=dungeon.offer;
      const itemId=offer.options.find(o=>o.itemId==='item:healing_draught')?.itemId??offer.options[0].itemId;
      dungeon=checkedDungeon(dungeonItem(dungeon,{...dungeonBoundary(dungeon),type:'claimReward',offerId:offer.id,itemId}));
    } else if (groundLoot) {
      const loot = dungeon.floors[dungeon.depth - 1].loot!.at(-1)!;
      dungeon = checkedDungeon(stepDungeon(dungeon, { id: dungeon.id, depth: dungeon.depth, revision: dungeon.revision, destination: loot.cell }));
    }
    for(const hero of dungeon.party)if(hero.hp>0&&hero.hp<hero.maxHp&&dungeon.ownership.consumables.length) {
      const used=dungeonItem(dungeon,{...dungeonBoundary(dungeon),type:'useItem',itemId:'item:healing_draught',heroId:hero.heroId});if(used.ok)dungeon=used.state;
    }
  }
  return null;
}

/** Real domain contact/victory boundary with a staged legal adjacent approach, not preceding browser traversal. */
export const dungeonGroundVictoryBoundary = (seed: number, slot = 0) => dungeonVictoryBoundary(seed, slot, true);

/** Structural three-record same-cell pile for capacity/persistence tests, not a preceding legal journey. */
export function dungeonGroundPileFixture(seed = 13, depth = 1): DungeonState {
  const base = freshDungeon(`ground-pile-${seed}`, seed);
  const floors = Array.from({ length: depth }, (_, index) => {
    const descriptor = floorDescriptor(seed, index + 1), map = floorMap(descriptor);
    return { descriptor, position: descriptor.upstairs, completed: 3,
      exploration: movableExploration(freshExploration(descriptor.seed, descriptor.upstairs, map), descriptor.seed, 3, 'ready') };
  });
  const floor = floors[depth - 1], map = floorMap(floor.descriptor);
  const cell = map.cells.findIndex((walkable, candidate) => walkable === 1 && candidate !== floor.descriptor.upstairs && candidate !== floor.descriptor.downstairs &&
    neighbors(candidate, map.width, map.height).some(origin => map.cells[origin] && origin !== floor.descriptor.upstairs && origin !== floor.descriptor.downstairs));
  const origin = neighbors(cell, map.width, map.height).find(candidate => map.cells[candidate] && candidate !== floor.descriptor.upstairs && candidate !== floor.descriptor.downstairs)!;
  const context = { ...base, depth };
  const pile = { ...floor, position: origin,
    exploration: { ...visit(floor.exploration, origin, map), pois: floor.exploration.pois.map(poi => ({ ...poi, x: cell % map.width, y: Math.floor(cell / map.width) })) },
    loot: [0, 1, 2].map(slot => dungeonLootReward(context, slot, slot, cell)) };
  return checkedDungeon(readDungeon({ ...context, floors: [...floors.slice(0, -1), pile] }));
}

/** Explicit capacity/overlap staging; the complete saved journey proves earned loot separately. */
export function sharedGroundPile(ownedCount: number, occupied = false) {
 for(let seed=1;seed<=64;seed++) {
  const base=freshDungeon(`ground-pile-${ownedCount}-${occupied}`,seed),depth=3;
  const floors=Array.from({length:depth},(_,i)=>{
   const descriptor=floorDescriptor(seed,i+1),map=floorMap(descriptor);
   return {descriptor,position:descriptor.upstairs,completed:i===depth-1?2:3,
    exploration:movableExploration(freshExploration(descriptor.seed,descriptor.upstairs,map),descriptor.seed,i===depth-1?2:3,'ready')};
  });
  const floor=floors[depth-1],map=floorMap(floor.descriptor),stairs=[floor.descriptor.upstairs,floor.descriptor.downstairs];
  const cell=map.cells.findIndex((open,index)=>open===1&&!stairs.includes(index)&&
   !floor.exploration.pois.some(p=>poiCell(p,map.width)===index)&&
   neighbors(index,map.width,map.height).some(n=>map.cells[n]&&!stairs.includes(n)&&!floor.exploration.pois.some(p=>poiCell(p,map.width)===n)));
  if(cell<0)continue;
  const origin=neighbors(cell,map.width,map.height).find(n=>map.cells[n]&&!stairs.includes(n)&&!floor.exploration.pois.some(p=>poiCell(p,map.width)===n))!;
  const loot=[0,1].map(slot=>dungeonLootReward({...base,depth},slot,slot,cell));
  if(loot.some(item=>dungeonContent.items[item.itemId].kind!=='equipment'))continue;
  const equipment=Array.from({length:ownedCount},(_,i)=>({instanceId:`${base.id}:floor:${Math.floor(i/3)+1}:reward:${i%3}:option:0`,itemId:'item:warding_charm' as const}));
  const party=base.party.map(hero=>{const progressed=progressHero(hero.heroId,180,hero.hp,dungeonContent.catalog);return {...progressed,hp:progressed.maxHp};});
  const state=checkedDungeon(readDungeon(atCell({...base,depth,party,
   ownership:{consumables:[],equipment,assignments:[]},
   floors:floors.map((f,index)=>index!==depth-1?f:{...f,loot,exploration:{...f.exploration,
    pois:f.exploration.pois.map(p=>p.encounterSlot<2||occupied?{...p,x:cell%map.width,y:Math.floor(cell/map.width)}:p)}})},origin)));
  return {state,cell,origin};
 }
 throw Error('No deterministic two-charm ground pile');
}

export function guardianFirstRewardFixture(): DungeonState {
 const depth=5;
 // Structural reward boundary isolates marker rendering, not preceding combat.
 const fresh=freshDungeon('guardian-first',1,undefined,true);
 const floors=Array.from({length:depth},(_,i)=>{
  const descriptor=floorDescriptor(fresh.seed,i+1),map=floorMap(descriptor);
  return {descriptor,position:descriptor.upstairs,completed:i===depth-1?0:3,
   exploration:freshExploration(descriptor.seed,descriptor.upstairs,map)};
 });
 const base=atEncounter({...fresh,depth,floors},2),floor=base.floors[depth-1],map=floorMap(floor.descriptor);
 const staged:DungeonState={...base,phase:'reward',floors:base.floors.map((f,i)=>i!==depth-1?f:{...floor,completed:1,
  exploration:{...movableExploration(floor.exploration,floor.descriptor.seed,0,'ready'),cleared:[2],active:2,revealed:Array.from({length:map.cells.length},(_,i)=>i)}})};
 return checkedDungeon(readDungeon({...staged,offer:dungeonOffer(staged)}));
}

export function savedBiomeEncounter(biome: 'forest' | 'desert', kind: 'normal' | 'elite' | 'vault' | 'boss') {
  const seeds = { forest: { normal: 0, elite: 9, vault: 0, boss: 0 }, desert: { normal: 1, elite: 2, vault: 1, boss: 1 } };
  const seed = seeds[biome][kind];
  const slot = kind === 'normal' ? 0 : kind === 'boss' ? 2 : 1;
  const base = freshDungeon('biome-view', seed), descriptor = floorDescriptor(seed, 2);
  if (descriptor.biome !== `${biome}-v1` || descriptor.encounters[slot].selection.kind !== kind) {
    throw Error(`Seed ${seed} no longer selects the ${biome} ${kind} encounter`);
  }
  const floor = { descriptor, position: descriptor.upstairs, completed: slot,
    exploration: freshExploration(descriptor.seed, descriptor.upstairs, floorMap(descriptor)) };
  const state = checkedDungeon(readDungeon({ ...base, depth: 2, floors: [{ ...base.floors[0], completed: 3 }, floor] }));
  return { slot, state };
}

/** Structural capacity fixture; not evidence of a preceding legal full playthrough. */
export function dungeonCapacityFixture(policy: DungeonEncounterPolicy = DUNGEON_ENCOUNTER_POLICY): DungeonState {
  for(let seed=1;seed<=100;seed++){
    const base=freshDungeon('dungeon-capacity-fixture',seed,policy);
    const floors=Array.from({length:4},(_,i)=>{const descriptor=floorDescriptor(seed,i+1,undefined,policy);return {descriptor,position:descriptor.upstairs,completed:i===3?1:3,exploration:freshExploration(descriptor.seed,descriptor.upstairs,floorMap(descriptor))};});
    const equipment=Array.from({length:6},(_,i)=>({instanceId:`${base.id}:floor:${Math.floor(i/2)+1}:reward:${i%2}:option:0`,itemId:'item:warding_charm' as const}));
    const candidate:DungeonState={...base,revision:100,depth:4,floors,phase:'reward',ownership:{consumables:[],equipment,assignments:[{heroId:'fighter',slot:'charm',instanceId:equipment[0].instanceId}]}};
    const offer=dungeonOffer(candidate);
    if(offer.options.every(o=>dungeonContent.items[o.itemId].kind==='equipment'))return checkedDungeon(readDungeon({...atEncounter(candidate,0),offer}));
  }
  throw Error('No two-charm capacity fixture');
}

/** Stages the party next to one encounter with no other in sight, wherever placement puts it. */
export function besideEncounter({ state, slot }: { state: DungeonState; slot: number }): DungeonState {
  const { descriptor, exploration } = state.floors[state.depth-1], map = floorMap(descriptor);
  const cells = exploration.pois.map(poi => poiCell(poi, map.width));
  const beside = neighbors(cells[slot], map.width, map.height).find(cell => map.cells[cell] && !cells.includes(cell)
    && cell !== descriptor.upstairs && cell !== descriptor.downstairs
    && currentSight(cell, map).filter(seen => cells.includes(seen)).length === 1);
  if (beside === undefined) throw Error('No cell shows this encounter alone');
  return checkedDungeon(readDungeon(atCell(state, beside)));
}

/** Structural position fixture, not evidence of UI traversal. */
export function atCell(s: DungeonState, position: number): DungeonState {
  const floors = [...s.floors], f = floors[s.depth-1];
  floors[s.depth-1] = { ...f, position, exploration: visit(f.exploration,position,floorMap(f.descriptor)) };
  return { ...s, floors };
}
// On seed 1 these legal steps move an encounter into or out of current sight.
export function dungeonSightTransition(entering: boolean) {
  const [position, destination, slot] = entering ? [47, 48, 1] : [307, 306, 0];
  const before = atCell({ ...freshDungeon('sight-movement', 1), stats: freshRunStats('since-upgrade') }, position);
  const after = checkedDungeon(stepDungeon(before, { id: before.id, depth: before.depth, revision: before.revision, destination }));
  return { before, after, slot };
}

export function atEncounter(s: DungeonState, slot = s.floors[s.depth-1].completed): DungeonState {
  return slot >= 3 ? s : atCell(s, poiCell(s.floors[s.depth-1].exploration.pois[slot], s.floors[s.depth-1].descriptor.size ?? 20));
}
/** Structural adjacent position for exercising the real stair-entry command. */
export function atStairApproach(s: DungeonState, direction: 'ascend' | 'descend' = 'descend') {
  const f = s.floors[s.depth-1], stair = direction === 'ascend' ? f.descriptor.upstairs : f.descriptor.downstairs;
  const map = floorMap(f.descriptor);
  const cell = neighbors(stair,map.width,map.height).find(n => map.cells[n] && !f.exploration.pois.some(p => poiCell(p,map.width) === n));
  if (cell === undefined) throw Error('No safe stair approach');
  return atCell(s, cell);
}
export const atDownstairs = (s: DungeonState) => atCell(s,s.floors[s.depth-1].descriptor.downstairs);

/** Structural cleared first-floor fixture under the current local policy, with two valid adjacent movement cells. */
export function clearedLocalFloorFixture(seed = 13, id = 'exploration-performance') {
  const base = freshLocalDungeon(id, seed);
  const floor = base.floors[0], map = floorMap(floor.descriptor);
  const cleared = floor.descriptor.encounters.map((_, slot) => slot);
  const stairs = [floor.descriptor.upstairs, floor.descriptor.downstairs];
  const occupied = new Set(floor.exploration.pois.map(poi => poiCell(poi, map.width)));
  const first = map.cells.findIndex((open, cell) => open === 1 && !stairs.includes(cell) && !occupied.has(cell) &&
    neighbors(cell, map.width, map.height).some(next => map.cells[next] === 1 && !stairs.includes(next) && !occupied.has(next)));
  const second = first >= 0
    ? neighbors(first, map.width, map.height).find(next => map.cells[next] === 1 && !stairs.includes(next) && !occupied.has(next))
    : undefined;
  if (first < 0 || second === undefined) throw Error(`No valid cleared-floor movement pair for seed ${seed}`);
  const state = checkedDungeon(readDungeon(atCell({
    ...base,
    floors: [{
      ...floor,
      completed: cleared.length,
      exploration: { ...floor.exploration, cleared, active: null },
    }],
  }, first)));
  return { state, first, second };
}

/** Deliberate existing reward/equipment/healing choices, shared by pure witness search and UI play. */
export function journeyPreparation(s: DungeonState): DungeonItemCommand | null {
  const boundary = dungeonBoundary(s);
  const fallen = s.party.find(h=>h.hp===0);
  const kit = 'item:revive_kit';
  if (['ready','reward'].includes(s.phase) && fallen && s.party.some(h=>h.hp>0) && s.ownership.consumables.some(c=>c.itemId===kit))
    return {...boundary,type:'useItem',itemId:kit,heroId:fallen.heroId};
  if (s.offer) return { ...boundary, type:'claimReward', offerId:s.offer.id,
    itemId:s.offer.options.find(o=>o.itemId===(fallen?kit:'item:healing_draught'))?.itemId??
      s.offer.options.find(o=>o.itemId==='item:healing_draught')?.itemId??
      s.offer.options.find(o=>dungeonContent.items[o.itemId].kind==='equipment')?.itemId??s.offer.options[0].itemId };
  if (s.phase !== 'ready') return null;
  const { equipment, assignments } = s.ownership;
  for (const { instanceId, itemId } of equipment) {
    const def = classGearCatalog[itemId];
    if (def.kind !== 'equipment' || assignments.some(a=>a.instanceId===instanceId)) continue;
    const hero = s.party.find(h=>h.hp>0&&def.eligibleHeroes.includes(h.heroId)&&!assignments.some(a=>a.heroId===h.heroId&&a.slot===def.slot));
    if (hero) return {...boundary,type:'equipItem',instanceId,heroId:hero.heroId,slot:def.slot};
  }
  const hurt = [...s.party].filter(h=>h.hp>0&&h.hp<h.maxHp)
    .sort((a,b)=>a.hp/a.maxHp-b.hp/b.maxHp)[0];
  return hurt&&s.ownership.consumables.some(c=>c.itemId==='item:healing_draught')?{...boundary,type:'useItem',itemId:'item:healing_draught',heroId:hurt.heroId}:null;
}

/** Legal domain witness search; browser acceptance enacts every turn and spatial step independently. */
export function dungeonJourney(seed: number, floorCount = 1, finishTargets = false) {
  let state = freshDungeon('biome-journey',seed);
  const battles: {selection: NonNullable<ReturnType<typeof dungeonBattle>>['selection']; commands:number; party: DungeonState['party']}[] = [];
  for(let depth=1;depth<=floorCount;depth++) {
    for(let slot=0;slot<3;slot++) {
      state=checkedDungeon(startDungeonBattle(atEncounter(state)));
      const built=dungeonBattle(state)!,battle=new BattleSession(built.catalog,state.activeBattle!,state.activeBattle!.seed,undefined,true,built.battlefield);
      for(let i=0;i<500&&battle.state.outcome==='ongoing';i++) {
        const p=battle.phase==='enemy'?battle.nextEnemy():(battle.prepare(playerDecision(battle.state,built.catalog,finishTargets)),battle.confirm());
        if(!p)throw Error('Journey policy stalled');battle.finishPresentation(p.token);
      }
      state=checkedDungeon(acceptDungeonBattle(state,battle.state));
      battles.push({selection:built.selection,commands:battle.state.commandCount,party:state.party});
      if(battle.state.outcome!=='playerWin')return {seed,battles,state,won:false};
      for(let i=0;i<20;i++){const command=journeyPreparation(state);if(!command)break;state=checkedDungeon(dungeonItem(state,command));}
    }
    if(depth<floorCount)state=checkedDungeon(travelDungeon(atDownstairs(state),'descend',state.revision));
  }
  return {seed,battles,state,won:true};
}

/** Single production Shaman encounter from an unplayed seed; UI tests enact traversal and all commands. */
export function shamanJourney(seed = 31) {
  const entry=walkWitness(freshDungeon('shaman-production-journey',seed));
  const built=dungeonBattle(entry)!;
  if(!entry.activeBattle!.units.some(u=>u.defId==='goblin_shaman'))throw Error('Shaman witness selected another composition');
  const battle=new BattleSession(built.catalog,entry.activeBattle!,entry.activeBattle!.seed,undefined,true,built.battlefield);
  for(let step=0;step<500&&battle.state.outcome==='ongoing';step++) {
    const p=battle.phase==='enemy'?battle.nextEnemy():(battle.prepare(playerDecision(battle.state,built.catalog)),battle.confirm());
    if(!p)throw Error('Shaman witness stalled');battle.finishPresentation(p.token);
  }
  if(battle.state.outcome==='ongoing')throw Error('Shaman witness did not finish');
  const replay = battle.replay;
  if (!replay) throw Error('Fresh Shaman journey did not record a full replay');
  return {seed,entry,state:battle.state,commands:replay.commands,events:battle.events,replay};
}

/** Full Fighter acceptance witness; source-backed encounters may require a new deterministic seed. */
export const FIGHTER_JOURNEY_SEED = 64;
export function fighterJourney(seed:number, policy: DungeonEncounterPolicy = DUNGEON_ENCOUNTER_POLICY, floorCount = 2) {
  let state=freshDungeon('fighter-production-journey',seed,policy),healed=false,taunted=false;
  const records:{entry:DungeonState;state:import('../../src/domain/types').BattleState;commands:readonly Command[];events:readonly import('../../src/domain/types').BattleEvent[]}[]=[];
  for(let depth=1;depth<=floorCount;depth++) {
    for(let slot=0;slot<3;slot++) {
      state=walkWitness(state);
      const entry=state,built=dungeonBattle(state)!,battle=new BattleSession(built.catalog,state.activeBattle!,state.activeBattle!.seed,undefined,true,built.battlefield);
      for(let step=0;step<500&&battle.state.outcome==='ongoing';step++) {
        if(battle.phase==='enemy'){const p=battle.nextEnemy();if(!p)throw Error('Fighter enemy stalled');battle.finishPresentation(p.token);continue;}
        const command=fighterDecision(battle.state,built.catalog,taunted);
        if(!battle.prepare(command).ok)throw Error('Fighter witness rejected');
        const p=battle.confirm();if(!p)throw Error('Fighter witness stalled');battle.finishPresentation(p.token);
        healed ||= command.type==='useAbility'&&command.abilityId==='ability:second_wind';
        taunted ||= command.type==='useAbility'&&command.abilityId==='ability:taunt';
      }
      records.push({entry,state:battle.state,commands:witnessCommands(battle.replay?.commands??battle.continuation!.commands),events:battle.events});
      state=checkedDungeon(acceptDungeonBattle(state,battle.state));
      if(battle.state.outcome!=='playerWin')return {seed,records,state,healed,taunted,depth,slot};
      state=collectEncounterLoot(state,entry);
      for(let i=0;i<20;i++){const command=journeyPreparation(state);if(!command)break;state=checkedDungeon(dungeonItem(state,command));}
    }
    if(depth<floorCount)state=checkedDungeon(travelDungeon(atDownstairs(state),'descend',state.revision));
  }
  return {seed,records,state,healed,taunted,depth:floorCount,slot:2};
}

/** Follow the nearest live marker with actual player steps and enemy movement. */
export function walkWitness(initial:DungeonState, onStep?: (destination: number) => void):DungeonState {
  let state=initial;
  const seen = new Set<string>(); let detour: number[] = [];
  for(let attempt=0;attempt<400;attempt++) {
    const f=state.floors[state.depth-1], live=f.exploration.pois.filter(p=>!clearedDungeonSlots(f).includes(p.encounterSlot));
    const width=f.descriptor.size ?? 20;
    // A same-speed chaser and greedy player can circle a corridor forever after
    // victory leaves the party at its origin. Plan a bounded legal interception
    // only when the ordinary nearest-marker route repeats its spatial state.
    const geometry = `${f.position}:${live.map(p => `${p.encounterSlot}@${poiCell(p,width)}`).join(',')}`;
    const repeated = seen.has(geometry);
    if (repeated) seen.clear();
    seen.add(geometry);
    if (repeated && !detour.length) detour = dungeonContactDetour(state);
    const blocked=new Set(live.map(p => poiCell(p,width)));
    if(state.depth>1)blocked.add(f.descriptor.upstairs);
    if(f.completed===3)blocked.add(f.descriptor.downstairs);
    const map=floorMap(f.descriptor),previous=new Map<number,number>([[f.position,-1]]),queue=[f.position];
    let destination:number|undefined;
    for(let i=0;i<queue.length&&destination===undefined;i++)for(const n of neighbors(queue[i],width,map.height))if(map.cells[n]&&!previous.has(n)){
      if(blocked.has(n)){if(live.some(p=>poiCell(p,width)===n)){previous.set(n,queue[i]);destination=n;break;}continue;}
      previous.set(n,queue[i]);queue.push(n);
    }
    if(destination===undefined)throw Error('No reachable encounter');
    let n=destination;while(previous.get(n)!==f.position)n=previous.get(n)!;
    n = detour.shift() ?? n;
    state=checkedDungeon(stepDungeon(state,{id:state.id,depth:state.depth,revision:state.revision,destination:n}));
    onStep?.(n);
    if(state.phase==='battle')return state;
  }
  throw Error('Encounter not reached');
}

/** Test route planning only. Callers still enact every selected step through their real owner/input. */
export function dungeonContactDetour(initial: DungeonState): number[] {
  const queue = [{ state: initial, path: [] as number[] }], seen = new Set<string>();
  for (let index = 0; index < queue.length && index < 512; index++) {
    const { state, path } = queue[index], floor = state.floors[state.depth - 1], map = floorMap(floor.descriptor);
    if (path.length >= 16) continue;
    for (const destination of neighbors(floor.position, map.width, map.height)) {
      if (!map.cells[destination] || state.depth > 1 && destination === floor.descriptor.upstairs ||
          floor.completed === 3 && destination === floor.descriptor.downstairs) continue;
      const moved = stepDungeon(state, { id: state.id, depth: state.depth, revision: state.revision, destination });
      if (!moved.ok) continue;
      const route = [...path, destination];
      if (moved.state.phase === 'battle') return route;
      const next = moved.state.floors[state.depth - 1], exploration = next.exploration;
      const key = canonical({ position: next.position, pois: exploration.pois, rng: exploration.movement?.rng });
      if (seen.has(key)) continue;
      seen.add(key); queue.push({ state: moved.state, path: route });
    }
  }
  throw Error('No bounded encounter interception');
}

/** A legal checkpoint at the last player decision before the party is defeated. */
export function dungeonDefeatBoundary(seed: number) {
  const entry = walkWitness(freshDungeon('dungeon-defeat-cutscene-fixture', seed));
  const built = dungeonBattle(entry)!;
  const initial = entry.activeBattle!;
  const battle = new BattleSession(built.catalog, initial, initial.seed, undefined, true, built.battlefield);
  let boundary: { snapshot: DungeonState; command: Command } | undefined;
  for (let turn = 0; turn < 500; turn++) {
    if (battle.phase === 'player') {
      const command: Command = { type: 'endTurn', unitId: battle.active.id };
      boundary = { snapshot: { ...entry, activeBattle: battle.state }, command };
      if (!battle.prepare(command).ok) throw Error('Defeat fixture rejected a wait command');
    }
    const step = battle.phase === 'enemy' ? battle.nextEnemy() : battle.confirm();
    if (!step) throw Error('Defeat fixture stalled');
    if (step.after.outcome === 'playerLoss' && boundary) return boundary;
    battle.finishPresentation(step.token);
  }
  throw Error('Defeat fixture did not reach a loss');
}

/** A witness explicitly walks to its newly earned item; this is not a grant or an automatic transition. */
function collectEncounterLoot(state: DungeonState, entry: DungeonState): DungeonState {
  const contact = entry.encounterEntry?.contact, floor = state.floors[state.depth - 1];
  if (state.phase !== 'ready' || contact === undefined || !floor.loot?.some(loot => loot.cell === contact && loot.remaining) ||
      state.depth > 1 && contact === floor.descriptor.upstairs || floor.completed === 3 && contact === floor.descriptor.downstairs) return state;
  return checkedDungeon(stepDungeon(state, { id: state.id, depth: state.depth, revision: state.revision, destination: contact }));
}

/** Current-source legal combat witness; its returned histories are replayable, never converted old saves. */
export function rangerJourney(seed:number) {
  let state=freshDungeon('ranger-production-journey',seed);
  const used={mark:false,pin:false},records:{entry:DungeonState;state:import('../../src/domain/types').BattleState;commands:readonly Command[];events:readonly import('../../src/domain/types').BattleEvent[]}[]=[];
  for(let depth=1;depth<=3;depth++) {
    for(let slot=0;slot<3;slot++) {
      state=walkWitness(state);
      const entry=state,built=dungeonBattle(state)!,battle=new BattleSession(built.catalog,state.activeBattle!,state.activeBattle!.seed,undefined,true,built.battlefield);
      for(let step=0;step<500&&battle.state.outcome==='ongoing';step++) {
        if(battle.phase==='enemy'){const p=battle.nextEnemy();if(!p)throw Error('Enemy stalled');battle.finishPresentation(p.token);continue;}
        const command=rangerDecision(battle.state,built.catalog,used);if(!battle.prepare(command).ok)throw Error('Ranger witness rejected');
        const p=battle.confirm();if(!p)throw Error('Ranger witness stalled');battle.finishPresentation(p.token);
        if(command.type==='useAbility'&&command.abilityId==='ability:mark_target')used.mark=true;
        if(command.type==='useAbility'&&command.abilityId==='ability:pinning_shot')used.pin=true;
      }
      records.push({entry,state:battle.state,commands:witnessCommands(battle.replay?.commands??battle.continuation!.commands),events:battle.events});
      state=checkedDungeon(acceptDungeonBattle(state,battle.state));
      if(battle.state.outcome!=='playerWin')return {seed,records,state,used};
      state=collectEncounterLoot(state,entry);
      for(let i=0;i<20;i++){const command=journeyPreparation(state);if(!command)break;state=checkedDungeon(dungeonItem(state,command));}
    }
    // Continue to a terminal boundary after proving both actions; a finite witness may end in victory or defeat.
    if(used.mark&&used.pin)return {seed,records,state,used};
    state=checkedDungeon(travelDungeon(atDownstairs(state),'descend',state.revision));
  }
  return {seed,records,state,used};
}

/** Current-source Mage combat witness; browser acceptance enacts all spatial steps and commands. */
export function mageJourney(seed:number) {
  let state=freshDungeon('mage-production-journey',seed);
  const used={snare:false,missiles:false},records:{entry:DungeonState;state:import('../../src/domain/types').BattleState;commands:readonly Command[];events:readonly import('../../src/domain/types').BattleEvent[]}[]=[];
  for(let depth=1;depth<=3;depth++) {
    for(let slot=0;slot<3;slot++) {
      state=walkWitness(state);
      const entry=state,built=dungeonBattle(state)!,battle=new BattleSession(built.catalog,state.activeBattle!,state.activeBattle!.seed,undefined,true,built.battlefield);
      for(let step=0;step<500&&battle.state.outcome==='ongoing';step++) {
        if(battle.phase==='enemy'){const p=battle.nextEnemy();if(!p)throw Error('Enemy stalled');battle.finishPresentation(p.token);continue;}
        // Once both earned abilities are witnessed, wait legally to a terminal
        // defeat instead of adding unrelated floors to this bounded witness.
        const command=used.snare&&used.missiles?{type:'endTurn' as const,unitId:battle.active.id}:mageDecision(battle.state,built.catalog,used.snare);if(!battle.prepare(command).ok)throw Error('Mage witness rejected');
        const p=battle.confirm();if(!p)throw Error('Mage witness stalled');battle.finishPresentation(p.token);
        if(command.type==='useAbility'&&command.abilityId==='ability:frost_snare')used.snare=true;
        if(p.events.filter(e=>e.type==='missileRolled').length>=2)used.missiles=true;
      }
      records.push({entry,state:battle.state,commands:witnessCommands(battle.replay?.commands??battle.continuation!.commands),events:battle.events});
      state=checkedDungeon(acceptDungeonBattle(state,battle.state));
      if(battle.state.outcome!=='playerWin')return {seed,records,state,used};
      state=collectEncounterLoot(state,entry);
      for(let i=0;i<20;i++){const command=journeyPreparation(state);if(!command)break;state=checkedDungeon(dungeonItem(state,command));}
    }
    if(depth<3)state=checkedDungeon(travelDungeon(atDownstairs(state),'descend',state.revision));
  }
  return {seed,records,state,used};
}

export const MAGE_JOURNEY_SEEDS = [64,79] as const;
/** Node-side search only. The optional simulator keeps negative tests independent of lucky real seeds. */
export function selectMageJourney(range:readonly [number,number]=MAGE_JOURNEY_SEEDS,simulate= mageJourney) {
  const [first,last]=range;
  if(!Number.isInteger(first)||!Number.isInteger(last)||first<0||last>0xffffffff||first>last||last-first>=16)
    throw Error('Mage seed range must contain 1–16 ascending uint32 candidates');
  const attempts:{seed:number;missing:string[]}[]=[];
  for(let seed=first;seed<=last;seed++) {
    const witness=simulate(seed),missing:string[]=[];
    if(witness.seed!==seed)throw Error(`Mage witness seed mismatch: requested ${seed}, received ${witness.seed}`);
    if(witness.state.party.find(h=>h.heroId==='mage')!.level<3)missing.push('earned level three');
    if(!witness.used.snare)missing.push('Frost Snare');
    if(!witness.used.missiles)missing.push('multiple missiles');
    if(witness.state.phase!=='defeat'||witness.state.activeBattle!==null)missing.push('terminal cleanup');
    if(missing.length){attempts.push({seed,missing});continue;}
    let blocked=false,expiredAtTurnEnd=false;
    for(const record of witness.records) {
      const catalog=dungeonBattle(record.entry)!.catalog;
      let state=record.entry.activeBattle!;
      const events:import('../../src/domain/types').BattleEvent[]=[];
      for(const command of record.commands) {
        if(state.units.find(u=>u.id===command.unitId)?.movementBlock?.abilityId==='ability:frost_snare'){
          blocked=true;if(command.type==='move')throw Error(`Mage seed ${seed} moved a Snared unit`);
        }
        const result=dispatch(state,command,catalog);
        if(!result.ok)throw Error(`Mage seed ${seed} replay rejected: ${result.reason}`);
        expiredAtTurnEnd ||= command.type==='endTurn'&&result.events.some(e=>e.type==='movementBlockExpired'&&e.unitId===command.unitId&&e.abilityId==='ability:frost_snare');
        state=result.state;events.push(...result.events);
      }
      if(canonical({state,events})!==canonical({state:record.state,events:record.events}))throw Error(`Mage seed ${seed} replay diverged`);
      if(state.units.some(u=>u.movementBlock!==undefined))missing.push('terminal status cleanup');
    }
    if(!blocked||!expiredAtTurnEnd)missing.push('Snared target turn and expiry');
    attempts.push({seed,missing});
    if(!missing.length)return {range:[first,last] as const,attempts,witness};
  }
  throw Error(`No qualifying Mage journey in ${first}–${last}: ${attempts.map(a=>`${a.seed}: ${a.missing.join(', ')}`).join('; ')}`);
}

/** Explicit level-three/position staging; this is not evidence of earned progression or exploration. */
export function stagedMageAbility(abilityId:'ability:frost_snare'|'ability:magic_missile', targetSide:'enemy'|'player'='enemy') {
  const fresh=freshDungeon('mage-focused-ability',190),party=fresh.party.map(h=>{
    const hero=progressHero(h.heroId,180,h.hp,dungeonContent.catalog);return {...hero,hp:hero.maxHp};
  });
  const entry=checkedDungeon(startDungeonBattle(atEncounter({...fresh,party}))),built=dungeonBattle(entry)!;
  const catalog:ContentCatalog=built.catalog;
  const initial=entry.activeBattle!,mage=initial.units.find(u=>u.defId==='mage')!,map=catalog.maps[initial.mapId];
  for(const target of initial.units.filter(u=>u.side===targetSide&&u.id!==mage.id))for(const cell of map.cells) {
    if(!built.catalog.terrains[cell.terrainId].walkable||initial.units.some(u=>u.id!==mage.id&&u.cell.x===cell.x&&u.cell.y===cell.y))continue;
    const battle={...initial,activeIndex:initial.initiative.indexOf(mage.id),units:initial.units.map(u=>u.id===mage.id?{...u,cell:{x:cell.x,y:cell.y}}:u)};
    const command={type:'useAbility' as const,unitId:mage.id,abilityId,target:{unitId:target.id}};
    if(!previewAbility(battle,command,built.catalog).ok)continue;
    return {state:checkedDungeon(readDungeon({...entry,activeBattle:battle})),command};
  }
  throw Error(`No legal staged Mage target for ${abilityId}`);
}

/** Stage level/HP/positions before casting; every effect and defeat transition is legal. */
export function snaredDefeatBoundary(kind:'source'|'target') {
  const fixture=stagedMageAbility('ability:frost_snare'),catalog=dungeonBattle(fixture.state)!.catalog;
  const initial={...fixture.state.activeBattle!,units:fixture.state.activeBattle!.units.map(u=>({...u,
    ...(kind==='target'&&u.id===1?{cell:{x:7,y:4}}:{}),
    hp:u.id===(kind==='source'?fixture.command.unitId:fixture.command.target.unitId)?1:u.hp}))};
  const cast=dispatch(initial,fixture.command,catalog);if(!cast.ok)throw Error(cast.reason);
  const session=new BattleSession(catalog,cast.state,cast.state.seed);
  const defeatedId=kind==='source'?fixture.command.unitId:fixture.command.target.unitId;
  for(let i=0;i<20&&session.state.outcome==='ongoing';i++) {
    const before=session.state;
    const player=session.phase==='player',command:Command=kind==='target'&&session.active.id===1&&!session.active.hasActed
      ? {type:'useAbility',unitId:1,abilityId:'ability:basic_attack',target:fixture.command.target}
      : {type:'endTurn',unitId:session.active.id};
    if(session.phase==='player')session.prepare(command);
    const step=session.phase==='enemy'?session.nextEnemy():session.confirm();if(!step)throw Error('Snared defeat stalled');
    if(step.events.some(e=>e.type==='defeated'&&e.unitId===defeatedId))return {
      state:checkedDungeon(readDungeon({...fixture.state,activeBattle:before})),command:player?command:null,
      initial,commands:[fixture.command,...session.continuation!.commands],expected:step.after,events:step.events,targetId:fixture.command.target.unitId,defeatedId};
    session.finishPresentation(step.token);
  }
  throw Error(`No legal Snared ${kind} defeat`);
}

/** Legal first-floor Fighter witness supplies the healed carry fixture in the current wire format. */
export function healedFighterBoundary() {
  let state=freshDungeon('fighter-production-journey',190);
  for(let slot=0;slot<3;slot++) {
    state=checkedDungeon(startDungeonBattle(atEncounter(state)));
    const entry=state,built=dungeonBattle(state)!,battle=new BattleSession(built.catalog,state.activeBattle!,state.activeBattle!.seed,undefined,true,built.battlefield);
    for(let step=0;step<500&&battle.state.outcome==='ongoing';step++) {
      const p=battle.phase==='enemy'?battle.nextEnemy():(battle.prepare(fighterDecision(battle.state,built.catalog,false)),battle.confirm());
      if(!p)throw Error('Fighter witness stalled');battle.finishPresentation(p.token);
    }
    if(battle.state.outcome!=='playerWin')throw Error('Fighter fixture did not win');
    if(slot===2)return {entry,state:battle.state};
    state=checkedDungeon(acceptDungeonBattle(state,battle.state));
    for(let i=0;i<20;i++){const command=journeyPreparation(state);if(!command)break;state=checkedDungeon(dungeonItem(state,command));}
  }
  throw Error('Missing healed Fighter boundary');
}

/** Two real cardinal steps into a live encounter; only the starting position is staged. */
export function dungeonContactApproach(slot: number, seed = 13) {
  const base = freshDungeon(`contact-${slot}-${seed}`, seed), floor = base.floors[0];
  const map = floorMap(floor.descriptor), target = poiCell(floor.exploration.pois[slot], map.width);
  const live = new Set(floor.exploration.pois.map(p => poiCell(p, map.width)));
  for (const approach of neighbors(target, map.width, map.height).filter(cell => map.cells[cell] && !live.has(cell))) {
    const from = neighbors(approach, map.width, map.height).find(cell => map.cells[cell] && !live.has(cell) && !neighbors(target, map.width, map.height).includes(cell));
    if (from !== undefined) return { state: atCell(base, from), approach, target };
  }
  throw Error('No two-step contact approach');
}

/** Two seeded live slots sharing a legal approach tile, with a player turn first on contact. */
export function adjacentDungeonContacts() {
  // Seed 65 puts the rival and target on either side of a walkable tile.
  const seed = 65;
  const base = freshDungeon(`adjacent-contacts-${seed}`, seed), floor = base.floors[0], map = floorMap(floor.descriptor);
  const occupied = floor.exploration.pois.map(poi => poiCell(poi, map.width));
  const [, rival, target] = occupied;
  const nearRival = neighbors(rival, map.width, map.height);
  const origin = neighbors(target, map.width, map.height).find(cell =>
    map.cells[cell] && nearRival.includes(cell) && !occupied.includes(cell));
  if (origin === undefined) throw Error(`Seed ${seed} no longer has a shared encounter approach`);
  const exploration = movableExploration(floor.exploration, floor.descriptor.seed, floor.completed, base.phase);
  const state = checkedDungeon(readDungeon(atCell({ ...base, floors: [{ ...floor, exploration }] }, origin)));
  // A first enemy turn would advance the published revision before the browser reaches player input.
  const entered = checkedDungeon(stepDungeon(state, { id: state.id, depth: state.depth, revision: state.revision, destination: target }));
  const battle = entered.activeBattle;
  if (battle?.units.find(unit => unit.id === battle.initiative[battle.activeIndex])?.side !== 'player') {
    throw Error(`Seed ${seed} no longer starts the target encounter on a player turn`);
  }
  return { state, origin, rival, target };
}

/** Saved production roster at a staged player turn beside the two Warriors. */
export function hobgoblinDungeonBoundary() {
  for (let seed = 0; seed < 128; seed++) {
    const descriptor = floorDescriptor(seed, 2);
    const selection = descriptor.encounters[1].selection;
    if (selection.encounter.id !== 'encounter:hobgoblin_formation') continue;
    const base = freshDungeon('hobgoblin-browser-boundary', seed);
    const floor = { descriptor, position: descriptor.upstairs, completed: 1,
      exploration: freshExploration(descriptor.seed, descriptor.upstairs, floorMap(descriptor)) };
    const staged = atEncounter({ ...base, depth: 2, floors: [{ ...base.floors[0], completed: 3 }, floor] });
    const entry = checkedDungeon(startDungeonBattle(staged));
    const battle = entry.activeBattle!;
    if (rollDie(battle.rng, 20).value < 10) continue;
    const initial = { ...battle, initiative: [1, 4, 2, 3, 5], activeIndex: 0,
      units: battle.units.map(unit => unit.id === 1 ? { ...unit, cell: { x: 3, y: 4 } } : unit) };
    return { entry: checkedDungeon(readDungeon({ ...entry, activeBattle: initial })), initial };
  }
  throw Error('No deterministic Hobgoblin boundary');
}

/** The same dungeon without the rules added since save format 20. The unreleased crafting formats build on this one. */
export function withoutLocalRules(state: DungeonState): DungeonState {
  const rules = localDungeonRules(state) ?? {};
  const kept = Object.fromEntries(Object.entries(state).filter(([field]) => !Object.hasOwn(rules, field))) as unknown as DungeonState;
  return { ...kept, floors: state.floors.map(({ sites: _, scouted: _scouted, ...floor }) => floor) };
}
export const format20Dungeon = (id: string, seed: number): DungeonState => withoutLocalRules(freshLocalDungeon(id, seed));
/**
 * Synthetic rarity-tracking local dungeon (format 23): materials, gathering and gear rarity switched on together.
 * Ordinary production starts set none of these flags until crafting rolls out (#890, #892).
 */
export function ratedLocalDungeon(id: string, seed: number): DungeonState {
  const local = format20Dungeon(id, seed), [floor] = local.floors;
  const rated = readDungeon({ ...local, materialLoot: DUNGEON_MATERIAL_LOOT, gathering: DUNGEON_GATHERING, gearRarity: DUNGEON_GEAR_RARITY,
    floors: [{ ...floor, nodes: dungeonGatherNodes(id, seed, floor.descriptor) }] });
  if (!rated.ok) throw Error(rated.reason);
  return rated.state;
}

/** Structural local dungeon with chosen encounters already cleared; it does not claim the fights were played. */
export function clearedLocalDungeon(seed: number, cleared: readonly (readonly number[])[], initial = freshLocalDungeon(`cleared-${seed}`, seed)): DungeonState {
  let state = initial;
  for (const [index, slots] of cleared.entries()) {
    const floors = [...state.floors], floor = floors[index];
    floors[index] = { ...floor, completed: slots.length, exploration: {
      ...movableExploration(floor.exploration, floor.descriptor.seed, slots.length, 'ready'), cleared: [...slots], active: null } };
    state = checkedDungeon(readDungeon({ ...state, floors }));
    if (index < cleared.length - 1) state = checkedDungeon(travelDungeon(atDownstairs(state), 'descend', state.revision));
  }
  return state;
}
/** The first seed whose floor `depth` holds this composition, with everything up to and including it cleared. */
export function clearedCompositionDungeon(compositionId: string, depth: number): DungeonState {
  for (let seed = 0; seed < 512; seed++) {
    const local = freshLocalDungeon(`cleared-${seed}`, seed);
    const plans = Array.from({ length: depth }, (_, index) => floorDescriptor(seed, index + 1, undefined, local.encounterPolicy).encounters);
    const slot = plans[depth - 1].findIndex(({ selection }) => 'compositionId' in selection && selection.compositionId === compositionId);
    if (slot < 0) continue;
    return clearedLocalDungeon(seed, plans.map((encounters, index) => index === depth - 1 ? [slot] : encounters.map((_, i) => i)), local);
  }
  throw Error(`No seed offers ${compositionId} at depth ${depth}`);
}
/** Start one encounter by stepping onto it from a free neighboring cell. */
export function contactBattle(state: DungeonState, slot: number): DungeonState {
  const floor = state.floors[state.depth - 1], map = floorMap(floor.descriptor);
  const contacts = floor.exploration.pois.map(poi => poiCell(poi, map.width));
  const origin = neighbors(contacts[slot], map.width, map.height).find(cell => map.cells[cell] && !contacts.includes(cell));
  if (origin === undefined) throw Error('No free approach');
  return checkedDungeon(startDungeonBattle(atCell(state, origin), contacts[slot]));
}
/** Put the party beside a cell without having visited it. */
export function besideCell(state: DungeonState, cell: number): DungeonState {
  const floor = state.floors[state.depth - 1], map = floorMap(floor.descriptor);
  const pois = floor.exploration.pois.map(poi => poiCell(poi, map.width));
  const beside = neighbors(cell, map.width, map.height).find(next => map.cells[next] && !pois.includes(next) &&
    next !== floor.descriptor.upstairs && next !== floor.descriptor.downstairs);
  if (beside === undefined) throw Error('No free neighbor');
  return checkedDungeon(readDungeon(atCell(state, beside)));
}
