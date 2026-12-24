import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord, TerrainId } from '../../src/content/types';
import { projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { FIREBALL_CANDIDATE } from '../../src/domain/fireball';
import { MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { dispatch } from '../../src/domain/turns';
import { runContext } from './runItemFixtures';

// A battle issued from a saved Mage L6 Fireball pick. It imports no test runner, so the browser fixture can mount it too.
const scope={policy:CLASS_FEAT_PROGRESSION_VERSION,mode:'local-dungeon',runId:'fireball-scope',revision:9} as const;
const mapId='map:forest_ruins';
const before=runContext.catalog, map=before.maps[mapId];
const ownership={consumables:[],equipment:[],assignments:[]};

type Health={fighter?:number;ranger?:number;mage?:number};
export function authored({terrain,foe=25,farFoe=true}:{
  terrain?:(x:number,y:number)=>TerrainId;foe?:number;farFoe?:boolean}={}):ContentCatalog {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:2,y:2},
    {id:2,side:'heroes',unitId:'ranger',x:1,y:5},
    {id:3,side:'heroes',unitId:'mage',x:1,y:3},
    {id:4,side:'enemies',unitId:'goblin_grunt',x:4,y:3},
    {id:5,side:'enemies',unitId:'goblin_grunt',x:5,y:3},
    ...(farFoe?[{id:6,side:'enemies',unitId:'goblin_grunt',x:7,y:6} as const]:[]),
  ];
  return {...before,
    maps:{...before.maps,[mapId]:{...map,spawns,cells:map.cells.map(tile=>({...tile,elevation:0,terrainId:terrain?.(tile.x,tile.y)??'grass'}))}},
    enemies:{...before.enemies,goblin_grunt:{...before.enemies.goblin_grunt,damageTraits:{piercing:'resistant',bludgeoning:'vulnerable'},
      stats:{...before.enemies.goblin_grunt.stats,maxHp:foe,dexterity:2}}},
  };
}
export function witness(pick:typeof FIREBALL_CANDIDATE|'class-feat:mage:haste'|null=FIREBALL_CANDIDATE,hp:Health={}) {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='mage'?840:0,hp:hp[heroId]??12}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const save=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='mage'?[
    {earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE},
    ...(pick?[{earnedTier:6 as const,candidateId:pick}]:[]),
  ]:[]})),context);
  if(!save.ok)throw Error('Invalid Fireball checkpoint');
  const admission={...scope,checkpoint:'exact-isolated-fireball-ready-9'};
  return {admission,source:{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,featText:save.text,party} as const};
}
export function fixture(seed=19,base=authored(),hp?:Health) {
  const {admission,source}=witness(FIREBALL_CANDIDATE,hp);
  const projected=projectClassFeatBattle(admission,source,base);if(!projected)throw Error('Fireball was not issued');
  const {catalog}=projected;
  const initial=initializeDungeonBattle(mapId,seed,catalog,projected.party,ownership,false);if(!initial)throw Error('Invalid Fireball battle');
  return {catalog,initial};
}

/** The Mage's first turn. Everyone before the Mage ends their turn without acting. */
export function mageFireballTurn() {
  const {catalog,initial}=fixture();
  let state=initial;
  while(state.initiative[state.activeIndex]!==3){
    const result=dispatch(state,{type:'endTurn',unitId:state.initiative[state.activeIndex]},catalog);
    if(!result.ok)throw Error(result.reason);
    state=result.state;
  }
  return {catalog,state};
}
