import { previousItemCatalog } from '../../src/content/items';
import { assert, describe, expect, it } from 'vitest';
import { CLASS_FEAT_PROGRESSION_VERSION, chooseClassFeatCandidate, freshClassFeatLedger, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { decodeShortRunFeatSnapshot as read, encodeShortRunFeatSnapshot as write,
  type ShortRunFeatSnapshot } from '../../src/domain/shortRunFeatEnvelope';
import { decodeRunSave, encodeRunSave, RUN_SAVE_MAX_CODE_UNITS } from '../../src/domain/runSaveEnvelope';
import { createRewardOffer, previousItemCatalogIdentity, rewardOffer } from '../../src/domain/rewards';
import { createRun, deriveRunSeed, runBoundaryId, transitionRun, type RunState } from '../../src/domain/run';
import { emptyItemOwnership } from '../../src/domain/items';
import { activeSnapshot, preparedSnapshot, rewardSnapshot, runContext } from '../helpers/runItemFixtures';

const scope = { mode: 'short-run', policy: CLASS_FEAT_PROGRESSION_VERSION, runId: 'item-fixture' } as const;
const sign = (text: string, changes: Record<string, unknown>) => {
  const {digest: _digest, ...unsigned} = JSON.parse(text);
  const body = { ...unsigned, ...changes };
  return canonical({ ...body, digest: hashJson(body) });
};
const parsed = (text: string) => read(text, scope, runContext);
const encode = (input: unknown) => write(input, scope, runContext);

function resting(run: RunState, revision = run.revision): ShortRunFeatSnapshot {
  const party = run.party.map(({ heroId, xp, hp }) => ({ heroId, xp, hp }));
  const component = encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp})),
    { ...scope, revision, party: party.map(({heroId,xp})=>({heroId,xp})) });
  assert(component.ok);
  return { seed:run.seed, encounterIndex:run.encounterIndex, phase:run.phase==='reward'?'reward':'preparation', revision,
    items:{ itemRevision:0, ownership:emptyItemOwnership(), offer:run.phase==='reward'?createRewardOffer(run,runContext.items):null },
    party, featText:component.text };
}

function boundary(run: RunState) {
  return { runId:run.id, revision:run.revision, encounterId:run.encounters[run.encounterIndex], boundaryId:runBoundaryId(run) };
}
function secondReward() {
  const prep = preparedSnapshot().items.run;
  const win = transitionRun(prep,{...boundary(prep),type:'completeBattle',outcome:'victory',party:prep.party},
    runContext.definition,runContext.catalog);
  assert(win.ok);
  return resting(win.state);
}
function featContext(s: ShortRunFeatSnapshot) {
  return { ...scope, revision:s.revision, party:s.party.map(({heroId,xp})=>({heroId,xp})) };
}

describe('opt-in short-run resting snapshot', () => {
  it('round-trips fresh and first-reward snapshots with no earned pick', () => {
    const fresh = createRun(scope.runId,123,runContext.definition,runContext.catalog); assert(fresh.ok);
    for (const run of [fresh.state,rewardSnapshot().items.run,preparedSnapshot().items.run]) {
      const snapshot = resting(run), text = encode(snapshot); assert(text);
      const loaded = parsed(text); assert(loaded);
      expect(loaded.snapshot).toEqual(snapshot);
      expect(loaded.heroes.map(hero=>hero.level)).toEqual([1,1,1]);
      const feats=decodeClassFeatSave(loaded.snapshot.featText,featContext(snapshot)); assert(feats.ok);
      expect(feats.ledgers.map(nextClassFeatOffer)).toEqual([null,null,null]);
      expect(decodeRunSave(text,runContext).ok).toBe(false);
    }
  });

  it('first offers level two at the second victory, preserves the reward and binds a pick at a later save revision', () => {
    const snapshot=secondReward(), text=encode(snapshot); assert(text);
    const roundtrip=parsed(text); assert(roundtrip);
    expect(JSON.parse(text).digest).toMatchInlineSnapshot(`"sha256:6d6553058bf88b38965a00f300d264901075c028cb7bdc7748efef1ccab3fce9"`);
    expect(roundtrip.snapshot.items.offer).toEqual(snapshot.items.offer);
    expect(roundtrip.heroes.map(h=>[h.xp,h.level,h.maxHp,h.hp])).toEqual([[60,2,24,24],[60,2,17,17],[0,1,11,0]]);
    const before=decodeClassFeatSave(snapshot.featText,featContext(snapshot)); assert(before.ok);
    expect(nextClassFeatOffer(before.ledgers[0])?.earnedTier).toBe(2);
    expect(nextClassFeatOffer(before.ledgers[2])).toBeNull();
    const chosen=chooseClassFeatCandidate(before.ledgers[0],{heroId:'fighter',earnedTier:2,candidateId:'class-feat:fighter:second-wind'}); assert(chosen.ok);
    const revision=snapshot.revision+1, component=encodeClassFeatSave([chosen.ledger,...before.ledgers.slice(1)],{...featContext(snapshot),revision});
    assert(component.ok);
    const available={...snapshot,revision,featText:component.text};
    const after=encode(available); assert(after);
    expect(parsed(after)?.snapshot).toEqual(available);
    expect(parsed(after)?.heroes[0].initialAbilities).not.toContain('ability:second_wind');
    const forgedRelabel=encodeClassFeatSave([chosen.ledger,...before.ledgers.slice(1)],featContext(snapshot)); assert(forgedRelabel.ok);
    expect(encode({...snapshot,featText:forgedRelabel.text})).toBeNull();
  });

  it('carries the earned tier into final preparation without accepting boss rewards or active combat', () => {
    const snapshot=secondReward();
    const next={...snapshot,phase:'preparation',encounterIndex:2,revision:4,items:{...snapshot.items,offer:null}};
    const before=decodeClassFeatSave(snapshot.featText,featContext(snapshot)); assert(before.ok);
    const text=encodeClassFeatSave(before.ledgers,featContext(next as ShortRunFeatSnapshot)); assert(text.ok);
    const prepared={...next,featText:text.text};
    const saved=encode(prepared); assert(saved);
    expect(parsed(saved)?.snapshot).toEqual(prepared);
    expect(encode({...prepared,phase:'reward'})).toBeNull();
    expect(encode({...prepared,phase:'battle'})).toBeNull();
    expect(encode({...prepared,activeBattle:activeSnapshot().activeBattle})).toBeNull();
  });

  it('rejects early level two, impossible XP sums/HP, wrong mode/run and detached components', () => {
    const first=resting(rewardSnapshot().items.run), second=secondReward(), text=encode(second); assert(text);
    for(const [base,xp] of [[first,60],[second,31],[second,90],[second,180]] as const) {
      const party=base.party.map(h=>h.heroId==='fighter'?{...h,xp}:h);
      const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp}));
      const reencoded=encodeClassFeatSave(ledgers,featContext({...base,party})); assert(reencoded.ok);
      expect(encode({...base,party,featText:reencoded.text})).toBeNull();
    }
    expect(read(text,{...scope,runId:'other'},runContext)).toBeNull();
    expect(read(text,{...scope,mode:'local-dungeon'} as unknown as typeof scope,runContext)).toBeNull();
    expect(read(text,scope,{...runContext,encounters:[...runContext.encounters].reverse()})).toBeNull();
    for (const patch of [{party:[...second.party].reverse()},
      {party:second.party.map(h=>({...h,hp:0}))},
      {party:second.party.map(h=>h.heroId==='fighter'?{...h,hp:25}:h)},
      {items:{...second.items,offer:null}},{items:{...second.items,itemRevision:-1}},{featText:first.featText},
      {revision:2},{revision:4},{seed:124},{boundary:{revision:3}}])
      expect(parsed(sign(text,{ payload:{...second,...patch} }))).toBeNull();
  });

  it('preserves one seeded equipment claim from a prior reward, not the pending reward', () => {
    const prepared = preparedSnapshot().items.run, s = resting(prepared);
    const id = `${prepared.id}:reward:0`, offer = rewardOffer({id,seed:deriveRunSeed(prepared.seed,'reward',0)},runContext.items);
    assert(offer);
    const ordinal = offer.options.findIndex(({itemId})=>runContext.items[itemId].kind === 'equipment');
    expect(ordinal).toBeGreaterThanOrEqual(0);
    const equipment = {instanceId:`${id}:option:${ordinal}`,itemId:offer.options[ordinal].itemId};
    const setEquipment = (instanceId: string) => ({ ...s.items, ownership:{...s.items.ownership,equipment:[{...equipment,instanceId}]} });
    const valid = {...s,items:setEquipment(equipment.instanceId)}, text = encode(valid); assert(text);
    expect(parsed(text)?.snapshot.items.ownership).toEqual(valid.items.ownership);
    expect(encode({...s,items:setEquipment(`${prepared.id}:reward:1:option:${ordinal}`)})).toBeNull();
  });

  it('admits only stocks obtainable from unclaimed prior seeded offers, not from pending or spent choices', () => {
    const s = resting(preparedSnapshot().items.run);
    const id = `${scope.runId}:reward:0`;
    const seed = Array.from({length: 32}, (_, i) => i).find(seed => {
      const offer = rewardOffer({id, seed: deriveRunSeed(seed, 'reward', 0)}, runContext.items)!;
      return new Set(offer.options.map(({itemId}) => runContext.items[itemId].kind)).size === 2;
    });
    assert(seed !== undefined);
    const offer = rewardOffer({id, seed: deriveRunSeed(seed, 'reward', 0)}, runContext.items)!;
    const ordinal = offer.options.findIndex(({itemId}) => runContext.items[itemId].kind === 'equipment');
    const equipment = [{ instanceId:`${id}:option:${ordinal}`, itemId:offer.options[ordinal].itemId }];
    const itemId = offer.options[1 - ordinal].itemId;
    const stock = { itemId, quantity:1 };
    const owned = s.items.ownership;
    const withStock = { ...s, seed, items:{ ...s.items, ownership:{ ...owned, consumables:[stock] } } };
    expect(encode(withStock)).not.toBeNull();
    expect(encode({...withStock, items:{ ...s.items, ownership:{ ...owned, consumables:[] } }})).not.toBeNull();
    expect(encode({...withStock, items:{ ...s.items, ownership:{ ...owned, consumables:[{...stock, quantity:2}] } }})).toBeNull();
    expect(encode({...withStock, items:{ ...s.items, ownership:{ ...owned, consumables:[stock], equipment } }})).toBeNull();
    const fresh = createRun(scope.runId, seed, runContext.definition, runContext.catalog); assert(fresh.ok);
    const before = resting(fresh.state);
    expect(encode({...before,items:{...before.items,ownership:{...owned,consumables:[stock]}}})).toBeNull();
  });

  it('does not admit a legacy reward policy inside a fresh feat snapshot', () => {
    const run = rewardSnapshot().items.run;
    assert(run.pendingReward);
    const s = resting(run);
    const legacy = rewardOffer(run.pendingReward, previousItemCatalog); assert(legacy);
    const offer = { ...legacy, version:1 as const, catalogIdentity:previousItemCatalogIdentity };
    expect(encode({...s,items:{...s.items,offer}})).toBeNull();
  });

  it('keeps existing legacy fixture bytes and admission independent of the tagged format', () => {
    const original=encodeRunSave(activeSnapshot(),runContext); assert(original.ok);
    expect(JSON.parse(original.text).digest).toMatchInlineSnapshot(`"sha256:2a9aba6c74fec838a6b7df2f6d1b2ad0448be6ec88fb38e3a016b39b7beed12e"`);
    const recovered=decodeRunSave(original.text,runContext); assert(recovered.ok);
    expect(encodeRunSave(recovered.state,runContext)).toEqual(original);
    expect(parsed(original.text)).toBeNull();
    const text=encode(secondReward()); assert(text);
    expect(parsed(' '+text)).toBeNull();
    expect(parsed(text.replace('"revision":3','"revision":5,"revision":3'))).toBeNull();
    expect(parsed(sign(text,{ format:2 }))).toBeNull();
    expect(parsed(sign(text,{ identity:'other' }))).toBeNull();
    expect(parsed(text+' '.repeat(RUN_SAVE_MAX_CODE_UNITS))).toBeNull();
  });
});
