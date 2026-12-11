import { dungeonContent } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import type { ContentCatalog } from '../content/types';
import { runEnemyTurn } from '../domain/ai';
import { projectClassFeatBattle } from '../domain/classFeatBattle';
import { projectClassFeatHero } from '../domain/classFeatHeroProjection';
import { awardClassFeatXp, CLASS_FEAT_XP_THRESHOLDS } from '../domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave } from '../domain/classFeatSaveEnvelope';
import { dungeonBattle, initializeDungeonBattle, settleWonDungeonEncounter, stepDungeon, type DungeonState } from '../domain/dungeon';
import { scopedFalseLifeBonus } from '../domain/falseLife';
import { ownsFighterL4Catalog } from '../domain/fighterL4Scope';
import { encounterBattleCatalog } from '../domain/dungeonEncounters';
import { settleDraughts } from '../domain/items';
import { encodeLocalDungeonFeatSnapshot, type LocalDungeonFeatScope, type LocalDungeonFeatSnapshot } from '../domain/localDungeonFeatEnvelope';
import { scopedMageShieldProfile } from '../domain/mageShield';
import { ownsRangerL4Catalog } from '../domain/rangerL4Scope';
import { progressHero } from '../domain/progression';
import { scopedScorchingRayProfile } from '../domain/scorchingRay';
import { dispatch } from '../domain/turns';
import type { BattleState } from '../domain/types';
import { isDenseArray } from '../domain/validation';
import { localDungeonFeatContext, localDungeonFeatTestRevisions, type LocalFeatStorage, type LocalFeatTestGrant } from './localDungeonFeatAuthority';

const maxApproachSteps = 128, maxPlayerCommands = 512;
// Development only; leave the first L6 checkpoint resting for Party picks.
const maxDepth = 4;
const maxEntryXpExclusive = CLASS_FEAT_XP_THRESHOLDS[5];
const maxAwardXpExclusive = CLASS_FEAT_XP_THRESHOLDS[6];
const maxLegacyGeometryXp = HERO_PROGRESSION.thresholds[4];

export function isLocalDungeonFeatTestDepth(world: LocalDungeonFeatSnapshot['world']) {
  return world.depth >= 1 && world.depth <= maxDepth && world.depth === world.floors.length;
}

export function isLocalDungeonFeatTestApproach(snapshot: LocalDungeonFeatSnapshot, destinations: unknown): destinations is unknown[] {
  return snapshot.world.phase === 'ready' && isLocalDungeonFeatTestDepth(snapshot.world) &&
    !snapshot.party.some(h => h.xp >= maxEntryXpExclusive) && isDenseArray(destinations, maxApproachSteps) && destinations.length > 0;
}

export function isLocalDungeonFeatTestAward(snapshot: LocalDungeonFeatSnapshot, xp: number) {
  return !snapshot.party.some(hero => hero.hp > 0 && hero.xp + xp >= maxAwardXpExclusive);
}

function approach(snapshot: LocalDungeonFeatSnapshot, destinations: unknown) {
  if (!isLocalDungeonFeatTestApproach(snapshot, destinations)) return null;
  // The ordinary geometry reader accepts at most 600 XP. Every admitted
  // hero is L1–5 and has the same maximum HP in both policies, so cap only
  // this transient view's XP. Preserve actual HP, survival and enemy scaling.
  // Rebuild the real combat catalog/party from the tagged checkpoint below.
  let entry: DungeonState = { ...snapshot.world, party: snapshot.party.map(hero =>
    progressHero(hero.heroId, Math.min(hero.xp, maxLegacyGeometryXp), hero.hp, dungeonContent.catalog)) };
  for (const destination of destinations) {
    if (typeof destination !== 'number' || !Number.isSafeInteger(destination)) return null;
    const { id, depth, revision } = entry;
    const moved = stepDungeon(entry, { id, depth, revision, destination });
    // Only ordinary cardinal travel downward within the witness is eligible.
    // Ascents, travel beyond the development witness and stairs-only paths never write.
    if (!moved.ok || moved.state.depth < depth || moved.state.depth > maxDepth) return null;
    entry = moved.state;
  }
  return entry.phase === 'battle' && entry.encounterEntry ? entry : null;
}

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

function restingVictory(scope: LocalDungeonFeatScope, snapshot: LocalDungeonFeatSnapshot, entry: DungeonState, battle: BattleState, xp: number) {
  const context = localDungeonFeatContext(scope, snapshot);
  const prior = decodeClassFeatSave(snapshot.featText, context);
  const ownership = settleDraughts(entry.ownership, battle.draughts);
  if (!prior.ok || !ownership) return null;
  const ledgers = [], party = [];
  for (const [index, hero] of snapshot.party.entries()) {
    const hp = battle.units.find(unit => unit.side === 'player' && unit.defId === hero.heroId)?.hp ?? 0;
    const before = projectClassFeatHero(hero, hero.heroId, dungeonContent.catalog);
    const award = awardClassFeatXp(prior.ledgers[index], xp, hp > 0);
    if (!before || !award.ok || award.ledger.xp >= maxAwardXpExclusive) return null;
    const after = projectClassFeatHero({ heroId: hero.heroId, xp: award.ledger.xp, hp }, hero.heroId, dungeonContent.catalog);
    if (!after) return null;
    const recovered = hp === 0 ? 0 : after.level > before.level ? after.maxHp : hp + Math.ceil((after.maxHp - hp) / 4);
    ledgers.push(award.ledger);
    party.push({ heroId: hero.heroId, xp: after.xp, hp: recovered });
  }
  // Only world/loot are reused. The tagged ledger and the scoped battle outcome
  // determine all XP/HP; an untagged accepted combat state is never submitted.
  const settled = settleWonDungeonEncounter(entry, battle, entry.party, ownership);
  if (!settled.ok || settled.state.phase !== 'ready') return null;
  const { party: _, ...world } = settled.state;
  const revision = context.revision + 1; // The full approach/victory is one durable mutation.
  const feats = encodeClassFeatSave(ledgers, { ...context, revision, party: party.map(({heroId, xp}) => ({heroId, xp})) });
  return feats.ok ? encodeLocalDungeonFeatSnapshot({ world: {...world, revision}, party, featText: feats.text }, scope) : null;
}

/**
 * Detached, disposable dev witness on the first four floors. The source
 * has to be provisioned in this isolated store, still resting, and
 * independently admitted. Active state does not survive a reload; only a
 * fully adjudicated victory may publish a new resting checkpoint.
 */
export function openLocalDungeonFeatTestEncounter(storage: LocalFeatStorage, expected: LocalDungeonFeatScope,
  checkpoint: string, destinations: unknown, localTestOnly?: LocalFeatTestGrant) {
  if (import.meta.env.DEV !== true || !localTestOnly) return null;
  try {
    const scope = Object.freeze({ ...expected });
    const writer = localDungeonFeatTestRevisions(storage, scope);
    if (!writer) return null;
    const current = writer.read();
    if (!current || current.checkpoint !== checkpoint || localTestOnly(scope, current.seed) !== true) return null;
    const entry = approach(current.state, destinations);
    const ordinary = entry && dungeonBattle(entry);
    if (!entry || !ordinary) return null;
    const xp = HERO_PROGRESSION.awards[ordinary.selection.kind];
    if (!isLocalDungeonFeatTestAward(current.state, xp)) return null;
    const context = localDungeonFeatContext(scope, current.state);
    const source = { checkpoint, context, phase: current.state.world.phase, hasActiveBattle: false, featText: current.state.featText, party: current.state.party };
    const base = { ...encounterBattleCatalog(ordinary.selection), maps:ordinary.catalog.maps, enemies:ordinary.catalog.enemies };
    const projected = projectClassFeatBattle({ ...scope, revision: current.revision, checkpoint }, source, base,
      { ownership:entry.ownership, items:dungeonContent.items });
    if (!projected) return null;
    const { catalog } = projected;
    const initial = initializeDungeonBattle(ordinary.state.mapId, ordinary.state.seed, catalog, projected.party, entry.ownership, true);
    if (!initial) return null;
    return {
      initial: structuredClone(initial),
      // This scope's detached catalog is recursively frozen before issuance;
      // cloning it would lose the capability needed for legal preview casts.
      catalog: scopedMageShieldProfile(catalog) || scopedScorchingRayProfile(catalog) || scopedFalseLifeBonus(catalog)!==undefined ||
        ownsFighterL4Catalog(catalog) || ownsRangerL4Catalog(catalog)
        ? catalog : structuredClone(catalog),
      kind: ordinary.selection.kind,
      async finish(commands: unknown) {
        try {
          if (import.meta.env.DEV !== true || localTestOnly(scope, current.seed) !== true) return 'notAdmitted' as const;
          if (writer.read()?.checkpoint !== checkpoint) return 'stale' as const;
          const victory = replayVictory(initial, catalog, commands);
          const text = victory && restingVictory(scope, current.state, entry, victory, xp);
          if (!text) return 'invalidVictory' as const;
          return await writer.commit(checkpoint, () => text, ({ seed }) => localTestOnly(scope, seed) === true);
        } catch { return 'failed' as const; }
      },
    };
  } catch { return null; }
}
