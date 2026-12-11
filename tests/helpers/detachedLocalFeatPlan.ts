import { HERO_IDS } from '../../src/content/constants';
import { dungeonContent } from '../../src/content/dungeon';
import { HERO_PROGRESSION } from '../../src/content/progression';
import { projectClassFeatHero } from '../../src/domain/classFeatHeroProjection';
import { planDungeonContactVictory, planDungeonReadyStep, planDungeonStairArrival, resolveDungeonEncounterGeometry } from '../../src/domain/dungeon';
import { settleDraughts } from '../../src/domain/items';
import type { LocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import type { BattleState } from '../../src/domain/types';
import { isLocalDungeonFeatTestApproach, isLocalDungeonFeatTestAward, isLocalDungeonFeatTestDepth } from '../../src/persistence/localDungeonFeatEncounter';

/** Test comparison only: takes a decoded resting checkpoint, never admits it or writes a save. */
export function planDetachedLocalFeatContact(snapshot: LocalDungeonFeatSnapshot, destinations: unknown) {
  try { return detachedContact(snapshot, destinations); }
  catch { return null; }
}

function detachedContact(snapshot: LocalDungeonFeatSnapshot, destinations: unknown) {
  if (!isLocalDungeonFeatTestApproach(snapshot, destinations)) return null;
  let world = snapshot.world;
  for (const [index, destination] of destinations.entries()) {
    if (typeof destination !== 'number' || !Number.isSafeInteger(destination) || world.revision === Number.MAX_SAFE_INTEGER) return null;
    const { id, depth, revision } = world;
    const step = planDungeonReadyStep(world, { id, depth, revision, destination });
    if (!step.ok) return null;
    if (step.kind === 'contact') {
      if (index !== destinations.length - 1) return null;
      const { slot } = step.entry;
      const plan = world.floors[depth - 1].descriptor.encounters[slot];
      if (!plan || !isLocalDungeonFeatTestAward(snapshot, HERO_PROGRESSION.awards[plan.selection.kind])) return null;
      const party = [];
      for (const [index, id] of HERO_IDS.entries()) {
        const hero = projectClassFeatHero(snapshot.party[index], id, dungeonContent.catalog);
        if (!hero) return null;
        party.push(hero);
      }
      const geometry = resolveDungeonEncounterGeometry({ seed: world.seed, depth, slot, plan, party });
      return geometry && { world: { ...world, revision: revision + 1 }, contact: step.entry, geometry, sourceRevision: snapshot.world.revision };
    }
    world = { ...world, ...step.patch };
    if (step.kind === 'stairs') {
      if (step.direction !== 'descend') return null;
      const arrival = planDungeonStairArrival(world, step.direction, revision);
      if (!arrival.ok) return null;
      world = { ...world, ...arrival.patch };
      if (!isLocalDungeonFeatTestDepth(world)) return null;
    }
    world = { ...world, revision: revision + 1 };
  }
  return null;
}

type DetachedContact = NonNullable<ReturnType<typeof planDetachedLocalFeatContact>>;

/** Compare the world only after the caller has run the real seeded battle replay. No XP, ledger or storage. */
export function planDetachedLocalFeatRest(plan: DetachedContact, winner: BattleState) {
  const { world, contact, geometry, sourceRevision } = plan;
  if (world.revision === Number.MAX_SAFE_INTEGER || winner.outcome !== 'playerWin' ||
      winner.seed !== geometry.seed || winner.mapId !== geometry.map.id) return null;
  const ownership = settleDraughts(world.ownership, winner.draughts);
  if (!ownership) return null;
  return { ...world, ...planDungeonContactVictory(world, contact), ownership, revision: sourceRevision + 1 };
}
