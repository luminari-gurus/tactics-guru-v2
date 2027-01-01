import { DungeonSession } from '../../src/app/DungeonSession';
import { createIsolatedAccountStorage } from '../../src/persistence/accountStorage';
import { createDungeonStorage } from '../../src/persistence/dungeonStorage';
import { dungeonAccountClosedKey } from '../../src/persistence/dungeonEndReceipt';
import { assert, expect, it } from 'vitest';
import { atWorkshop, freshRankedDungeon, readDungeon, stepDungeon } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { playableDungeonRuleset, rankedDungeonV5, rankedDungeonV6 } from '../../src/domain/rankedDungeonVersions';
import { prepareRankedDungeonReplay, verifyRankedDungeonReplay, verifyRankedShopRequest } from '../../src/domain/rankedDungeonReplay';
import { replayCraft } from '../../src/domain/rankedShop';
import { profileOpening } from '../../src/domain/shopBalance';
import { freezeRankedFinish, rankedShopRequest } from '../../src/persistence/rankedFinishOutbox';
import { createRankedDungeonVerificationWorker } from '../../src/server/rankedDungeonVerification';

const board=rankedDungeonV6, playerId='owner', runId='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const shopOpening=profileOpening({dungeons:[],materials:[
  {materialId:'material:arcane-dust',quantity:4},{materialId:'material:leather-scrap',quantity:8}]});
const admission={playerId,runId,seed:279,rulesetId:board.id,status:'open',createdAt:10,
  ruleset:{...board,opensAt:1,closesAt:20,finishBy:30},shopOpening} as const;
const walk={type:'walk',destination:69} as const;
const charm={type:'craft',recipeId:'recipe:warding-charm'} as const;
const potion={type:'craft',recipeId:'recipe:healing-draught'} as const;

it('restores only v6 workshop worlds with exact seeded gear and both draught outcomes',()=>{
  expect(playableDungeonRuleset(board.id)).toBeUndefined();
  const start=freshRankedDungeon(runId,279,board);
  const old=freshRankedDungeon(runId,279,rankedDungeonV5);
  expect(start.floors).toEqual(old.floors);
  expect(readDungeon({...old,workshops:start.workshops}).ok).toBe(false);
  expect(readDungeon({...start,shops:'material-shop-v1'}).ok).toBe(false);
  const step=stepDungeon(start,{id:runId,depth:1,revision:0,destination:69});assert(step.ok);
  expect(atWorkshop(step.state)).toBe(true);
  const first=replayCraft(step.state,shopOpening,charm);assert(first);
  expect(first.deposit).toEqual([{instanceId:runId+':craft:0',itemId:'item:warding_charm',rarity:'rare'}]);
  const second=replayCraft(first.world,first.balance,potion);assert(second);
  expect(second.world.ownership.consumables[0].quantity).toBe(2);
  const third=replayCraft(second.world,second.balance,potion);assert(third);
  expect(third.world.ownership.consumables[0].quantity).toBe(3);
  expect(third.balance.materials).toEqual([]);
  expect(replayCraft(third.world,third.balance,potion)).toBeNull();
  const saved=encodeDungeon(third.world), prior=encodeDungeon(old);assert(saved.ok && prior.ok);
  expect(JSON.parse(saved.text).format).toBe(25);
  expect(JSON.parse(saved.text).identity).not.toBe(JSON.parse(prior.text).identity);
  expect(decodeDungeon(saved.text)).toEqual({ok:true,state:third.world});
  expect(decodeDungeon(prior.text)).toEqual({ok:true,state:old});
});

it('replays the frozen debits through a legal defeat, including verifier restarts',()=>{
  const finish=freezeRankedFinish(admission,[walk,charm,potion,potion,
    ...[70,71,91,92,93,94,114,115,135].map(destination=>({type:'walk' as const,destination})),
    ...[2,1,3,2,1,3,2,1,3,2,1,1,1].map(unitId=>({type:'combat' as const,decision:{type:'endTurn' as const,unitId}}))]);
  assert(finish.status==='pending' && finish.replay);
  const replay=finish.replay;
  const result=verifyRankedDungeonReplay(replay,admission,playerId);
  expect(result).toMatchObject({ok:true,outcome:'defeat',shopBalance:{materials:[]}});
  const key=new Uint8Array(32).fill(7);
  let job=createRankedDungeonVerificationWorker(key,2)(replay,admission,playerId);
  assert(job.status==='pending');
  for(let i=0;job.status==='pending' && i<150;i++)
    job=createRankedDungeonVerificationWorker(key,2)(replay,admission,playerId,job.checkpoint);
  expect(job).toMatchObject({status:'complete',result});
});

it('refuses off-tile, unfunded, forged, foreign and previous-board craft proposals',async()=>{
  const text=rankedShopRequest(admission,[walk],charm)!;
  const verify=(value:string)=>verifyRankedShopRequest(value,admission,playerId,async()=>true);
  expect((await verify(text))?.craft?.deposit).toHaveLength(1);
  expect(await verify(rankedShopRequest(admission,[],charm)!)).toBeNull();
  expect(await verify(rankedShopRequest(admission,[walk,charm,charm],charm)!)).toBeNull();
  expect(await verify(text.replace('"type":"craft"','"type":"craft","success":true'))).toBeNull();
  expect(await verify(text.replace('warding-charm','revive-kit'))).toBeNull();
  expect(prepareRankedDungeonReplay(text,admission,'foreign').ok).toBe(false);
  const earlier={...admission,rulesetId:rankedDungeonV5.id};
  expect(prepareRankedDungeonReplay(JSON.stringify({...JSON.parse(text),version:5,rulesetId:earlier.rulesetId}),earlier,playerId).ok).toBe(false);
  expect(prepareRankedDungeonReplay(text,{...admission,shopOpening:{...shopOpening,materials:[]}},playerId).ok).toBe(false);
});

it('never treats a profile workshop or its earned charm as guest property after sign-out', async () => {
  const start = freshRankedDungeon(runId,279,board);
  const step = stepDungeon(start,{id:runId,depth:1,revision:0,destination:69}); assert(step.ok);
  const craft = replayCraft(step.state,shopOpening,charm); assert(craft);
  const data = new Map<string,string>();
  const disk = { getItem:(key:string)=>data.get(key)??null,
    setItem:(key:string,value:string)=>{data.set(key,value);}, removeItem:(key:string)=>{data.delete(key);} };
  const saves = createDungeonStorage(()=>disk);
  assert(saves.save(craft.world).ok);
  const guest = createIsolatedAccountStorage({materials:shopOpening.materials,dungeons:[]});
  const before = guest.inspectBytes();
  const owner = new DungeonSession(start,saves,null,()=>0,task=>{void task();});
  owner.setMaterialAccount(()=>guest.storage);
  assert(owner.continue(owner.inspect()));
  await owner.flushPlaytime();
  expect.soft(owner.workshop()).toBeNull();
  expect(await owner.endRun()).toBe('ended');
  expect(data.get(dungeonAccountClosedKey(runId)) ?? '').not.toContain(':craft:');
  expect(guest.inspectBytes()).toEqual(before);
});
