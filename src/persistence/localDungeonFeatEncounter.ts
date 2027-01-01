import { hashJson } from '../domain/contentIdentity';
import { ICE_STORM_CANDIDATE } from '../domain/iceStorm';
import { SOLID_FOG_CANDIDATE } from '../domain/solidFog';
import { mountTestPartyView, type LocalDungeonFeatPartyView } from '../app/localDungeonFeatPartyView';
import { LOCAL_DUNGEON_FEAT_TEST_MAX_DEPTH } from './localDungeonFeatTestBounds';
export { isLocalDungeonFeatTestDepth } from './localDungeonFeatTestBounds';
import { scopedFireballProfile } from '../domain/fireball';
import { scopedHasteProfile } from '../domain/haste';
import { scopedBarkskinProfile } from '../domain/barkskin';
import { scopedSpikeGrowthProfile } from '../domain/spikeGrowth';
import { dungeonContent } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import type { ContentCatalog } from '../content/types';
import { runEnemyTurn } from '../domain/ai';
import { inspectEarnedFighterL10TestParty, MAGE_L10_TEST_OPTIONS, inspectEarnedRangerL10TestParty, projectClassFeatBattle, projectDetachedMageL8Witness, projectEarnedFighterL10TestBattle, projectEarnedMageL10TestBattle, projectEarnedRangerL10TestBattle } from '../domain/classFeatBattle';
import { projectClassFeatHero } from '../domain/classFeatHeroProjection';
import { awardClassFeatXp, CLASS_FEAT_XP_THRESHOLDS, nextClassFeatOffer } from '../domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave } from '../domain/classFeatSaveEnvelope';
import { initializeDungeonBattle, planDungeonContactVictory, planDungeonReadyStep, planDungeonStairArrival,
  resolveDungeonEncounterGeometry } from '../domain/dungeon';
import { ownsCleaveCatalog } from '../domain/cleave';
import { scopedDrivingBashProfile } from '../domain/drivingBash';
import { scopedEntangleProfile } from '../domain/entangle';
import { scopedManyshotProfile } from '../domain/manyshot';
import { scopedFalseLifeBonus } from '../domain/falseLife';
import { ownsFighterL4Catalog } from '../domain/fighterL4Scope';
import { encounterBattleCatalog } from '../domain/dungeonEncounters';
import { settleDraughts } from '../domain/items';
import { encodeLocalDungeonFeatSnapshot, type LocalDungeonFeatScope, type LocalDungeonFeatSnapshot } from '../domain/localDungeonFeatEnvelope';
import { scopedMageShieldProfile } from '../domain/mageShield';
import { ownsRangerL4Catalog } from '../domain/rangerL4Scope';
import { scopedScorchingRayProfile } from '../domain/scorchingRay';
import { dispatch } from '../domain/turns';
import type { BattleState } from '../domain/types';
import { isDenseArray } from '../domain/validation';
import { localDungeonFeatContext, localDungeonFeatTestRevisions, type LocalFeatStorage, type LocalFeatTestGrant } from './localDungeonFeatAuthority';

const maxApproachSteps = 128, maxPlayerCommands = 512;
const defaultWitness = { depth:LOCAL_DUNGEON_FEAT_TEST_MAX_DEPTH, entryXpExclusive:CLASS_FEAT_XP_THRESHOLDS[7],
  awardXpExclusive:CLASS_FEAT_XP_THRESHOLDS[8] } as const;
// A separate test entry can prove actual victories up to an earned L10
// checkpoint. It deliberately cannot enter after the first L10 award.
const earnL10Witness = { depth:8, entryXpExclusive:CLASS_FEAT_XP_THRESHOLDS[9],
  awardXpExclusive:CLASS_FEAT_XP_THRESHOLDS[10] } as const;
const afterFighterL10Witness = { depth:9, entryXpExclusive:CLASS_FEAT_XP_THRESHOLDS[10],
  awardXpExclusive:CLASS_FEAT_XP_THRESHOLDS[10] } as const;
const afterRangerL10Witness = Object.freeze({...afterFighterL10Witness});
const afterMageL10Witness = Object.freeze({...afterFighterL10Witness});
const mageL8CarryWitness=Object.freeze({...earnL10Witness});
type WitnessBounds = typeof defaultWitness | typeof earnL10Witness | typeof afterFighterL10Witness | typeof afterRangerL10Witness | typeof afterMageL10Witness | typeof mageL8CarryWitness;

function withinDepth(world: LocalDungeonFeatSnapshot['world'], bounds: WitnessBounds) {
  return world.depth >= 1 && world.depth <= bounds.depth && world.depth === world.floors.length;
}

function isLocalDungeonFeatTestApproach(snapshot: LocalDungeonFeatSnapshot, destinations: unknown, bounds: WitnessBounds): destinations is unknown[] {
  return snapshot.world.phase === 'ready' && withinDepth(snapshot.world, bounds) &&
    !snapshot.party.some(h => h.xp >= bounds.entryXpExclusive) && isDenseArray(destinations, maxApproachSteps) && destinations.length > 0;
}

function isLocalDungeonFeatTestAward(snapshot: LocalDungeonFeatSnapshot, xp: number, bounds: WitnessBounds) {
  return !snapshot.party.some(hero => hero.hp > 0 && hero.xp + xp >= bounds.awardXpExclusive);
}

// The checkpoint is already decoded and admitted. Only deterministic query
// patches enter this preview; it never constructs or saves an active world.
function approach(snapshot: LocalDungeonFeatSnapshot, destinations: unknown, bounds: WitnessBounds) {
  if (!isLocalDungeonFeatTestApproach(snapshot, destinations, bounds)) return null;
  let world = snapshot.world;
  for (const [index, destination] of destinations.entries()) {
    if (typeof destination !== 'number' || !Number.isSafeInteger(destination) || world.revision === Number.MAX_SAFE_INTEGER) return null;
    const { id, depth, revision } = world;
    const step = planDungeonReadyStep(world, { id, depth, revision, destination });
    if (!step.ok) return null;
    if (step.kind === 'contact') {
      return index === destinations.length - 1 ? { world: { ...world, revision: revision + 1 }, contact: step.entry } : null;
    }
    world = { ...world, ...step.patch };
    if (step.kind === 'stairs') {
      // Only a new downward arrival within the dev witness may lead to combat.
      if (step.direction !== 'descend' || depth >= bounds.depth) return null;
      const arrival = planDungeonStairArrival(world, step.direction, revision);
      if (!arrival.ok) return null;
      const next = arrival.patch.floors[depth];
      // A saved floor can retain a valid older biome selection. Keep the
      // ordinary reader's no-repeated-biome check at the generated crossing.
      if (!next || next.descriptor.biome === world.floors[depth - 1].descriptor.biome) return null;
      world = { ...world, ...arrival.patch };
    }
    world = { ...world, revision: revision + 1 };
  }
  return null;
}

type ContactPreview = NonNullable<ReturnType<typeof approach>>;

function replayVictory(initial: BattleState, catalog: ContentCatalog, commands: unknown): BattleState | null {
  if (!isDenseArray(commands, maxPlayerCommands) || !commands.length) return null;
  let state = initial;
  const active = () => state.units.find(unit => unit.id === state.initiative[state.activeIndex])!;
  // The host submits player intents only. Every enemy turn is regenerated using
  // the same deterministic policy, not chosen by the supplied transcript.
  const enemies = () => {
    while (state.outcome === 'ongoing' && active().side === 'enemy') {
      const next = runEnemyTurn(state, active().id, catalog);
      if (!next.ok || next.state.commandCount <= state.commandCount) return false;
      state = next.state;
    }
    return true;
  };
  if (!enemies()) return null;
  for (const intent of commands) {
    if (state.outcome !== 'ongoing' || active().side !== 'player') return null;
    const result = dispatch(state, intent, catalog);
    if (!result.ok) return null;
    state = result.state;
    if (!enemies()) return null;
  }
  return state.outcome === 'playerWin' ? state : null;
}

function restingVictory(scope: LocalDungeonFeatScope, snapshot: LocalDungeonFeatSnapshot, entry: ContactPreview, battle: BattleState, xp: number, bounds: WitnessBounds) {
  const { world, contact } = entry;
  if (world.revision === Number.MAX_SAFE_INTEGER) return null;
  const context = localDungeonFeatContext(scope, snapshot);
  const prior = decodeClassFeatSave(snapshot.featText, context);
  const ownership = settleDraughts(world.ownership, battle.draughts);
  if (!prior.ok || !ownership) return null;
  const ledgers = [], party = [];
  for (const [index, hero] of snapshot.party.entries()) {
    const hp = battle.units.find(unit => unit.side === 'player' && unit.defId === hero.heroId)?.hp ?? 0;
    const before = projectClassFeatHero(hero, hero.heroId, dungeonContent.catalog);
    const award = awardClassFeatXp(prior.ledgers[index], xp, hp > 0);
    if (!before || !award.ok || award.ledger.xp >= bounds.awardXpExclusive) return null;
    const after = projectClassFeatHero({ heroId: hero.heroId, xp: award.ledger.xp, hp }, hero.heroId, dungeonContent.catalog);
    if (!after) return null;
    const recovered = hp === 0 ? 0 : after.level > before.level ? after.maxHp : hp + Math.ceil((after.maxHp - hp) / 4);
    ledgers.push(award.ledger);
    party.push({ heroId: hero.heroId, xp: after.xp, hp: recovered });
  }
  const revision = context.revision + 1; // The full approach/victory is one durable mutation.
  const feats = encodeClassFeatSave(ledgers, { ...context, revision, party: party.map(({heroId, xp}) => ({heroId, xp})) });
  const resting = { ...world, ...planDungeonContactVictory(world, contact), ownership, revision };
  return feats.ok ? encodeLocalDungeonFeatSnapshot({ world: resting, party, featText: feats.text }, scope) : null;
}

/**
 * Detached, disposable dev witness on the first six floors. The source
 * has to be provisioned in this isolated store, still resting, and
 * independently admitted. Active state does not survive a reload; only a
 * fully adjudicated victory may publish a new resting checkpoint.
 */
export function openLocalDungeonFeatTestEncounter(storage: LocalFeatStorage, expected: LocalDungeonFeatScope,
  checkpoint: string, destinations: unknown, localTestOnly?: LocalFeatTestGrant) {
  return openEncounter(storage, expected, checkpoint, destinations, defaultWitness, localTestOnly);
}

/** Direct test entry only, with the same issued fresh handle, locks and replay as the default witness.
 * No app calls this method, and regular Party/encounter admission remains on the six-floor policy.
 */
export function openLocalDungeonFeatL10EarnTestEncounter(storage: LocalFeatStorage, expected: LocalDungeonFeatScope,
  checkpoint: string, destinations: unknown, localTestOnly: LocalFeatTestGrant) {
  return openEncounter(storage, expected, checkpoint, destinations, earnL10Witness, localTestOnly);
}

/** Existing six-floor test Party; neither this host nor its preview admits floor nine. */
export function mountLocalDungeonFeatTestParty(view:LocalDungeonFeatPartyView,storage:LocalFeatStorage,
  expected:LocalDungeonFeatScope,granted?:LocalFeatTestGrant) {
  const scope=Object.freeze({...expected});
  return mountTestPartyView(view,storage,scope,granted,undefined,(checkpoint,destinations,previewGrant,onCommitted)=>
    openEncounter(storage,scope,checkpoint,destinations,defaultWitness,previewGrant,onCommitted));
}

/**
 * The only floor-nine test entry owns the whole Party lifecycle. The raw
 * encounter opener stays private; a checkpoint and grant alone cannot open it.
 */
export function createLocalDungeonFeatFighterL10ChoiceWitness(storage:LocalFeatStorage,expected:LocalDungeonFeatScope,
  checkpoint:string,granted:LocalFeatTestGrant) {
  if (import.meta.env.DEV!==true || !checkpoint) return null;
  const scope=Object.freeze({...expected});
  const writer=localDungeonFeatTestRevisions(storage,scope);
  const origin=writer?.read();
  if (!writer || origin?.checkpoint!==checkpoint) return null;
  function inspect(read:NonNullable<typeof origin>) {
    const context=localDungeonFeatContext(scope,read.state);
    const input={checkpoint:read.checkpoint,context,phase:read.state.world.phase,hasActiveBattle:false,
      featText:read.state.featText,party:read.state.party};
    return inspectEarnedFighterL10TestParty({...scope,revision:read.revision,checkpoint:read.checkpoint},input,dungeonContent.catalog);
  }
  const before=inspect(origin);
  if (!before || before.fighterL10Pick) return null;
  let active=false, disposedReload=false, selected:string|undefined;
  const witness={
    allows:(candidate:string)=>candidate===(selected??checkpoint),
    saved(previous:string,next:string) {
      if (!active || selected || previous!==checkpoint) return;
      const saved=writer.read();
      if (saved?.checkpoint===next && saved.revision===origin.revision+1 && inspect(saved)?.fighterL10Pick) selected=next;
    },
  };
  const mount=(view:LocalDungeonFeatPartyView)=>{
    if (active) return null;
    const current=writer.read();
    if (!current || !witness.allows(current.checkpoint)) return null;
    const host=mountTestPartyView(view,storage,scope,granted,witness);
    if (!host) return null;
    const isReload=selected!==undefined;
    let disposed=false;
    active=true;
    return {
      refresh:host.refresh,
      dispose() {
        if (disposed) return;
        host.dispose();
        disposed=true;active=false;
        if (isReload) disposedReload=true;
      },
    };
  };
  const openNextEncounter=(destinations:unknown)=>{
    if (active || !disposedReload || !selected) return null;
    return openEncounter(storage,scope,selected,destinations,afterFighterL10Witness,
      (request,seed)=>!active && disposedReload && granted(request,seed));
  };
  return Object.assign(mount,{openNextEncounter});
}

/** The Ranger witness owns the real Party lifecycle and a single post-reload encounter. */
export function createLocalDungeonFeatRangerL10ChoiceWitness(storage:LocalFeatStorage,expected:LocalDungeonFeatScope,
  checkpoint:string,granted:LocalFeatTestGrant) {
  if (import.meta.env.DEV!==true || !checkpoint) return null;
  const scope=Object.freeze({...expected});
  const writer=localDungeonFeatTestRevisions(storage,scope);
  const origin=writer?.read();
  if (!writer || origin?.checkpoint!==checkpoint || origin.state.world.depth!==8) return null;
  const context=localDungeonFeatContext(scope,origin.state);
  const projected=inspectEarnedRangerL10TestParty({...scope,revision:origin.revision,checkpoint},{
    context,checkpoint,phase:origin.state.world.phase,hasActiveBattle:false,
    featText:origin.state.featText,party:origin.state.party,
  },dungeonContent.catalog);
  if (!projected || projected.rangerL10Pick) return null;

  let current=checkpoint, active=false, disposedReload=false;
  const mount=(view:LocalDungeonFeatPartyView)=>{
    if (active || writer.read()?.checkpoint!==current) return null;
    const host=mountTestPartyView(view,storage,scope,granted,undefined,undefined,current);
    if (!host) return null;
    const isReload=current!==checkpoint;
    active=true;
    let disposed=false;
    return {refresh:host.refresh, dispose() {
      if (disposed) return;
      const selected=host.rangerSelection();
      disposed=true;
      try { host.dispose(); }
      finally {
        active=false;
        if (selected && writer.read()?.checkpoint===selected) current=selected;
        if (isReload) disposedReload=true;
      }
    }};
  };
  return Object.assign(mount,{openNextEncounter(destinations:unknown) {
    if (active || !disposedReload || current===checkpoint) return null;
    return openEncounter(storage,scope,current,destinations,afterRangerL10Witness,
      (request,seed)=>!active && disposedReload && granted(request,seed));
  }});
}

// The generic test Party host can only consume a short-lived mount permit
// from the owner below. Neither a copied checkpoint nor an issued store alone
// can create it; the map and issuance are private to this composition module.
const mageL10PartyMounts=new WeakMap<object,{storage:LocalFeatStorage;scope:LocalDungeonFeatScope;checkpoint:string}>();

export function consumeMageL10PartyMount(permit:object,storage:LocalFeatStorage,scope:LocalDungeonFeatScope) {
  const mounted=mageL10PartyMounts.get(permit);
  if (import.meta.env.DEV!==true || !mounted || mounted.storage!==storage ||
      mounted.scope.runId!==scope.runId || mounted.scope.policy!==scope.policy || mounted.scope.mode!==scope.mode) return null;
  mageL10PartyMounts.delete(permit);
  return mounted.checkpoint;
}

/** DEV-only owner of the real L8 save/reload, natural L10 rewards and subsequent
 * L10 Party selection/reload. Only that same owner can open the first floor-nine contact. */
export function createMageL8CarryTestWitness(storage:LocalFeatStorage,expected:LocalDungeonFeatScope,
  pendingCheckpoint:string,granted:LocalFeatTestGrant) {
  if (import.meta.env.DEV!==true || !pendingCheckpoint) return null;
  const scope=Object.freeze({...expected});
  const writer=localDungeonFeatTestRevisions(storage,scope), origin=writer?.read();
  if (!writer || origin?.checkpoint!==pendingCheckpoint || origin.state.world.depth!==6 || origin.state.world.phase!=='ready' ||
      origin.state.party[2].hp<=0 || origin.state.party[2].xp>=CLASS_FEAT_XP_THRESHOLDS[9]) return null;
  const ledger=(read:NonNullable<typeof origin>)=>{
    const save=decodeClassFeatSave(read.state.featText,localDungeonFeatContext(scope,read.state));
    return save.ok ? save.ledgers[2] : null;
  };
  const original=ledger(origin);
  if (!original || nextClassFeatOffer(original)?.earnedTier!==8) return null;
  let current=pendingCheckpoint, picked:string|undefined, mounting=false, reloaded=false;
  let selectedL10:string|undefined, reloadedL10:string|undefined;
  return {
    mount(view:LocalDungeonFeatPartyView) {
      const before=writer.read();
      if (mounting || reloaded || before?.checkpoint!==current || before.state.world.depth!==6) return null;
      const host=mountTestPartyView(view,storage,scope,granted,undefined,undefined,undefined,true);
      if (!host) return null;
      const isReload=!!picked;
      mounting=true;
      let disposed=false;
      return {refresh:host.refresh,dispose() {
        if (disposed) return;
        disposed=true;
        const confirmed=host.mageL8Selection();
        try {host.dispose();}
        finally {
          mounting=false;
          if (isReload && writer.read()?.checkpoint===current) reloaded=true;
          else if (!picked && confirmed?.before===pendingCheckpoint) {
            const saved=writer.read();
            const mage=saved && ledger(saved);
            const selected=mage?.picks.at(-1);
            if (saved?.checkpoint===confirmed.after && saved.revision===origin.revision+1 &&
                mage?.xp===original.xp && selected?.earnedTier===8 && selected.candidateId===confirmed.candidateId &&
                hashJson(mage.picks.slice(0,-1))===hashJson(original.picks)) {
              current=saved.checkpoint;
              picked=selected.candidateId;
            }
          }
        }
      }};
    },
    mountLevel10(view:LocalDungeonFeatPartyView,checkpoint:string) {
      if (import.meta.env.DEV!==true || !picked || !reloaded || mounting || checkpoint!==current) return null;
      const before=writer.read(), original=before && ledger(before);
      if (before?.checkpoint!==current || before.state.world.depth!==8 ||
          !original?.picks.some(pick=>pick.earnedTier===8 && pick.candidateId===picked)) return null;
      const selectedRemount=selectedL10===current;
      const permit=Object.freeze({});
      mageL10PartyMounts.set(permit,{storage,scope,checkpoint:current});
      let host:ReturnType<typeof mountTestPartyView>;
      try {host=mountTestPartyView(view,storage,scope,granted,undefined,undefined,undefined,false,permit);}
      finally {mageL10PartyMounts.delete(permit);}
      if (!host) return null;
      mounting=true;
      let disposed=false;
      return {refresh:host.refresh,dispose() {
        if (disposed) return;
        disposed=true;
        const selectedCheckpoint=host.mageL10Selection();
        try {host.dispose();}
        finally {mounting=false;}
        if (selectedRemount && writer.read()?.checkpoint===current) reloadedL10=current;
        if (selectedCheckpoint) {
          const saved=writer.read(), mage=saved && ledger(saved), selected=mage?.picks.at(-1);
          if (saved?.checkpoint===selectedCheckpoint && saved.revision===before.revision+1 &&
              mage?.xp===original.xp && selected?.earnedTier===10 &&
              MAGE_L10_TEST_OPTIONS.some(id=>id===selected.candidateId) &&
              hashJson(mage.picks.slice(0,-1))===hashJson(original.picks)) {
            current=selectedCheckpoint;
            selectedL10=selectedCheckpoint;
          }
        }
      }};
    },
    openAfterLevel10(checkpoint:string,destinations:unknown) {
      const ownsReload=()=>!mounting && checkpoint===current && checkpoint===selectedL10 && checkpoint===reloadedL10;
      if (!ownsReload()) return null;
      return openEncounter(storage,scope,checkpoint,destinations,afterMageL10Witness,
        (request,seed)=>ownsReload() && granted(request,seed));
    },
    openNext(checkpoint:string,destinations:unknown) {
      if (!picked || !reloaded || mounting || checkpoint!==current) return null;
      const read=writer.read();
      const selected=read && ledger(read)?.picks.at(-1);
      if (read?.checkpoint!==current || read.state.party[2].hp<=0 || selected?.earnedTier!==8 ||
          selected.candidateId!==picked || picked!==ICE_STORM_CANDIDATE && picked!==SOLID_FOG_CANDIDATE) return null;
      return openEncounter(storage,scope,checkpoint,destinations,mageL8CarryWitness,
        (request,seed)=>current===checkpoint && granted(request,seed),
        next=>{if (current===checkpoint) current=next;});
    },
  };
}

function openEncounter(storage: LocalFeatStorage, expected: LocalDungeonFeatScope, checkpoint: string,
  destinations: unknown, bounds: WitnessBounds, localTestOnly?: LocalFeatTestGrant, onCommitted?:(checkpoint:string)=>void) {
  if (import.meta.env.DEV !== true || !localTestOnly) return null;
  try {
    const scope = Object.freeze({ ...expected });
    const writer = localDungeonFeatTestRevisions(storage, scope);
    if (!writer) return null;
    const current = writer.read();
    if (!current || current.checkpoint !== checkpoint || localTestOnly(scope, current.seed) !== true) return null;
    const mageCarry=bounds===mageL8CarryWitness;
    const rangerWitness=bounds===afterRangerL10Witness;
    const mageWitness=bounds===afterMageL10Witness;
    const postPick=mageWitness || rangerWitness || bounds===afterFighterL10Witness;
    const heroIndex=mageWitness?2:rangerWitness?1:0, hero=current.state.party[heroIndex];
    if (postPick && (current.state.world.depth!==8 || hero?.heroId!==(mageWitness?'mage':rangerWitness?'ranger':'fighter') ||
      hero.hp<=0 || hero.xp<CLASS_FEAT_XP_THRESHOLDS[9])) return null;
    const entry = approach(current.state, destinations, bounds);
    if (!entry || (postPick && entry.world.depth!==9) || (mageCarry && entry.world.depth<7)) return null;
    const { world, contact: { slot } } = entry;
    const plan = world.floors[world.depth - 1].descriptor.encounters[slot];
    if (!plan) return null;
    const xp = HERO_PROGRESSION.awards[plan.selection.kind];
    if (!isLocalDungeonFeatTestAward(current.state, xp, bounds)) return null;
    const party = [];
    for (const row of current.state.party) {
      const hero = projectClassFeatHero(row, row.heroId, dungeonContent.catalog);
      if (!hero) return null;
      party.push(hero);
    }
    const geometry = resolveDungeonEncounterGeometry({ seed: world.seed, depth: world.depth, slot, plan, party });
    if (!geometry) return null;
    const { map, selection, baseline } = geometry;
    const context = localDungeonFeatContext(scope, current.state);
    const source = { checkpoint, context, phase: current.state.world.phase, hasActiveBattle: false, featText: current.state.featText, party: current.state.party };
    const base = { ...encounterBattleCatalog(selection), maps:{ ...baseline.maps, [map.id]:map }, enemies:baseline.enemies };
    const project = mageCarry?projectDetachedMageL8Witness:mageWitness?projectEarnedMageL10TestBattle:rangerWitness?projectEarnedRangerL10TestBattle:postPick?projectEarnedFighterL10TestBattle:projectClassFeatBattle;
    const projected = project({ ...scope, revision: current.revision, checkpoint }, source, base,
      { ownership:world.ownership, items:dungeonContent.items });
    if (!projected) return null;
    const { catalog } = projected;
    const initial = initializeDungeonBattle(map.id, geometry.seed, catalog, projected.party, world.ownership, true);
    if (!initial) return null;
    return {
      initial: structuredClone(initial),
      // This scope's detached catalog is recursively frozen before issuance;
      // cloning it would lose the capability needed for legal preview casts.
      catalog: mageCarry || postPick || scopedMageShieldProfile(catalog) || scopedScorchingRayProfile(catalog) || scopedFalseLifeBonus(catalog)!==undefined ||
        ownsFighterL4Catalog(catalog) || ownsRangerL4Catalog(catalog) || ownsCleaveCatalog(catalog) ||
        scopedDrivingBashProfile(catalog) || scopedManyshotProfile(catalog) || scopedEntangleProfile(catalog) ||
        scopedBarkskinProfile(catalog) || scopedSpikeGrowthProfile(catalog) || scopedFireballProfile(catalog) || scopedHasteProfile(catalog)
        ? catalog : structuredClone(catalog),
      kind: selection.kind,
      async finish(commands: unknown) {
        try {
          if (import.meta.env.DEV !== true || localTestOnly(scope, current.seed) !== true) return 'notAdmitted' as const;
          if (writer.read()?.checkpoint !== checkpoint) return 'stale' as const;
          const victory = replayVictory(initial, catalog, commands);
          const text = victory && victory.seed === initial.seed && victory.mapId === initial.mapId &&
            restingVictory(scope, current.state, entry, victory, xp, bounds);
          if (!text) return 'invalidVictory' as const;
          // The CAS rotates this canonical source into backup. Bind the next
          // owner token to those exact two bytes, not whatever a later read sees.
          const primary=onCommitted && encodeLocalDungeonFeatSnapshot(current.state,scope);
          if (onCommitted && !primary) return 'failed' as const;
          const result=await writer.commit(checkpoint, () => text, ({ seed }) => localTestOnly(scope, seed) === true);
          if (result==='committed' && primary) onCommitted?.(hashJson([text,primary]));
          return result;
        } catch { return 'failed' as const; }
      },
    };
  } catch { return null; }
}
