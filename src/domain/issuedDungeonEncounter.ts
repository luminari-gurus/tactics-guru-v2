import { hashJson } from './contentIdentity';
import { bindScorchingRayCatalog } from './scorchingRay';
import { bindFighterL4Catalog, LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import { bindRangerL4Catalog } from './rangerL4Scope';
import { dungeonContent } from '../content/dungeon';
import { projectClassFeatHero } from './classFeatHeroProjection';
import { issuedFeatAction } from './classFeatL10PlaytestProjection';
import { removeMovementBlock } from './effects';
import { contentVersion, readBattleState } from './battle';
import { acceptDungeonBattle, dungeonBattle, dungeonBoundary, dungeonItem, stepDungeon, type DungeonState } from './dungeon';
import { dungeonProgressStats } from './runStats';
import { hasShape, isPlainRecord } from './validation';

export const tierFourCheckpoint = 6;
export const mageTierFourCheckpoint = tierFourCheckpoint + 3;
export const issuedBattleLimit = mageTierFourCheckpoint + 1;
export const reviveMage = { type: 'item', choice: { type: 'useItem', itemId: 'item:revive_kit', heroId: 'mage' } } as const;
export type IssuedStep = number | typeof reviveMage;

export function isMageRevival(input: unknown): input is typeof reviveMage {
  return hasShape(input, ['type', 'choice']) && input.type === 'item' &&
    hasShape(input.choice, ['type', 'itemId', 'heroId']) && input.choice.type === 'useItem' &&
    input.choice.itemId === 'item:revive_kit' && input.choice.heroId === 'mage';
}

export function issuedEncounterEntry(entry: DungeonState, steps: readonly IssuedStep[], candidateIds: readonly string[]) {
  const actions = candidateIds.map(issuedFeatAction);
  if (!actions.length || !entry.stats) return null;
  const wins = dungeonProgressStats(entry).battlesWon;
  const tierFour = wins >= tierFourCheckpoint;
  if (wins >= issuedBattleLimit || entry.party.some(hero => hero.level > (tierFour ? 4 : 3))) return null;
  const ray = actions.find(profile => profile?.kind === 'scorchingRay');
  if (!!ray !== (wins === mageTierFourCheckpoint)) return null;
  const expected = ray ? 6 : tierFour ? 5 : 3;
  if (wins >= 2 && (actions.length !== expected || new Set(candidateIds).size !== actions.length)) return null;
  const power = actions.find(profile => profile?.kind === 'powerAttack');
  const rapid = actions.find(profile => profile?.kind === 'rapidShot');
  if (tierFour ? !power || !rapid : power || rapid) return null;
  if (typeof steps[0] !== 'number') return null;
  for (const destination of steps) {
    if (typeof destination !== 'number' && (!isMageRevival(destination) || dungeonProgressStats(entry).battlesWon < 3)) return null;
    const next = typeof destination === 'number'
      ? stepDungeon(entry, { id: entry.id, revision: entry.revision, depth: entry.depth, destination })
      : dungeonItem(entry, { ...dungeonBoundary(entry), ...destination.choice });
    if (!next.ok) return null;
    entry = next.state;
  }
  if (entry.phase !== 'battle' || !entry.activeBattle) return null;
  // Check the owner against earned progression independently of legacy unlocks.
  for (const action of actions) {
    if (!action) return null;
    const owner = action.owners[0];
    const selected = entry.party.find(hero => hero.heroId === owner);
    if (!selected || !selected.hp) return null;
    const { heroId, xp, hp } = selected;
    const projected = projectClassFeatHero({ heroId, xp, hp }, heroId, dungeonContent.catalog);
    if (!projected || projected.level < (action.requiredLevel ?? 1) || projected.level !== selected.level || projected.maxHp !== selected.maxHp) return null;
    // Level 3 and higher saves must retain Dungeon's complete learned list. issuedDecision
    // still admits only starting actions and the party's actual selections.
    if (selected.level === 2 && action.kind !== 'frostSnare') {
      const learned = [...projected.initialAbilities, action.id].sort();
      entry = { ...entry, party: entry.party.map(hero => hero.heroId === heroId ? { ...hero, learned } : hero) };
    }
  }
  const action = actions.find(profile => profile?.kind === 'frostSnare');
  const source = dungeonBattle(entry);
  if (!source) return null;
  if (!action) return { entry, source, accept: acceptDungeonBattle };

  // Frost Snare is level 3 in ordinary Dungeon. Only this in-memory encounter
  // and its replay use the Tier 2 profile and corresponding content identity.
  let catalog = { ...source.catalog, abilities: { ...source.catalog.abilities, [action.id]: action } };
  if (power && rapid) {
    // Bind the existing combat profiles only to this in-memory encounter.
    const scoped = Object.freeze({ ...catalog,
      abilities: Object.freeze({ ...catalog.abilities, [power.id]: power, [rapid.id]: rapid, ...(ray && { [ray.id]: ray }) }),
      ...(ray && { classFeatMageL4: Object.freeze({ abilityId: ray.id, checkpointDigest: hashJson(entry) }) }),
      classFeatBattle: Object.freeze({ version: LOCAL_CLASS_FEAT_BATTLE_PREVIEW, mode: 'local-dungeon',
        runId: entry.id, revision: entry.revision }) });
    if (ray) bindScorchingRayCatalog(scoped);
    bindFighterL4Catalog(scoped);
    bindRangerL4Catalog(scoped);
    catalog = scoped;
  }
  const versions = { ...source.state.versions, content: contentVersion(catalog) };
  const state = { ...source.state, versions };
  const accept: typeof acceptDungeonBattle = (current, battle) => {
    const checked = readBattleState(battle, catalog);
    if (!checked.ok) return { ok: false, reason: 'invalidBattle' };
    // Run all normal Dungeon checks on the legacy representation. Only the
    // issued battle can carry a live snare or the one-use ray flag between commands.
    const units = checked.state.units.map(unit => {
      const legacy = unit.movementBlock?.abilityId === action.id ? removeMovementBlock(unit) : unit;
      if (!legacy.scorchingRayUsed) return legacy;
      const { scorchingRayUsed, ...ordinary } = legacy;
      return ordinary;
    });
    const next = acceptDungeonBattle(current, { ...checked.state, versions: source.state.versions, units });
    if (!next.ok || battle.outcome !== 'ongoing') return next;
    return { ...next, state: { ...next.state, activeBattle: checked.state } };
  };
  return { entry: { ...entry, activeBattle: state }, source: { ...source, catalog, state }, accept };
}

// Other heroes may have earned offers too. Never authorize their automatic
// legacy unlocks without a corresponding pick.
export function issuedDecision(input: unknown, selection: string | readonly string[]) {
  if (!isPlainRecord(input)) return false;
  if (input.type !== 'useAbility') return input.type === 'move' || input.type === 'endTurn' || input.type === 'drinkDraught';
  const ids = typeof selection === 'string' ? [selection] : selection;
  return ['ability:basic_attack', 'ability:guarded_strike', 'ability:high_shot', 'ability:magic_missile',
    ...ids.map(id => issuedFeatAction(id)?.id)].some(id => id === input.abilityId);
}
