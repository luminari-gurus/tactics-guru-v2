import { dungeonProgressStats } from './runStats';
import { dungeonContent } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import { projectClassFeatHero } from './classFeatHeroProjection';
import { projectClassFeatL10PlaytestRoster } from './classFeatL10PlaytestProjection';
import { CLASS_FEAT_L10_PLAYTEST_SAVE_PINS as pins, decodeClassFeatL10PlaytestSave, encodeClassFeatL10PlaytestSave,
  type ClassFeatL10PlaytestSave } from './classFeatL10PlaytestSave';
import { issueL10PlaytestCatalogProof } from './classFeatL10PlaytestScope';
import { awardClassFeatXp, type ClassFeatLedger } from './classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave } from './classFeatSaveEnvelope';
import { hashCanonical } from './contentIdentity';
import { dungeonItemWith, planDungeonContactVictory, planDungeonReadyStep, planDungeonStairArrival,
  type DungeonItemCommand, type DungeonState, type ExplorationCommand } from './dungeon';
import { DUNGEON_SAVE_MAX_BYTES } from './dungeonSaveEnvelope';
import { featJourney, type Rest } from './featJourney';
import { settleDraughts } from './items';
import { freshLocalDungeonFeatSnapshot } from './localDungeonFeatEnvelope';

type Save = ClassFeatL10PlaytestSave;
export interface DungeonFeatRest extends Rest {
  save: Save;
  view: DungeonState;
}
type Action = { type: 'step'; command: ExplorationCommand } | { type: 'item'; command: DungeonItemCommand };

function context({ world, party }: Pick<Save, 'world' | 'party'>) {
  return { mode: pins.policy.mode, policy: pins.policy.progression, runId: world.id, revision: world.revision,
    party: party.map(({ heroId, xp }) => ({ heroId, xp })) };
}
function encode(world: Save['world'], party: Save['party'], ledgers: readonly ClassFeatLedger[]) {
  const component = encodeClassFeatSave(ledgers, context({ world, party }));
  return component.ok ? encodeClassFeatL10PlaytestSave({ pins, world, party, featText: component.text }) : null;
}
function contact({ save: { world } }: DungeonFeatRest, destination: number | null) {
  if (destination === null) return null;
  const plan = planDungeonReadyStep(world, { id: world.id, depth: world.depth, revision: world.revision, destination });
  return plan.ok && plan.kind === 'contact' ? plan.entry : null;
}

export const dungeonFeatJourney = featJourney<DungeonFeatRest, Action>({
  mode: 'local-dungeon',
  limit: DUNGEON_SAVE_MAX_BYTES,
  fresh(id, seed) {
    return encodeClassFeatL10PlaytestSave({ ...freshLocalDungeonFeatSnapshot(id, seed), pins });
  },
  readRest(text) {
    const save = decodeClassFeatL10PlaytestSave(text);
    if (!save) return null;
    const { world, party, featText } = save;
    const ctx = context(save);
    const ledgers = decodeClassFeatSave(featText, ctx);
    const roster = projectClassFeatL10PlaytestRoster(pins.policy, ctx, featText, party, dungeonContent.catalog);
    if (!ledgers.ok || !roster) return null;
    const view = { ...world, party: roster.map(({ selected: _, ...hero }) => hero) };
    return { id: world.id, seed: world.seed, revision: world.revision, ended: world.phase === 'defeat',
      text, ledgers: ledgers.ledgers, save, view };
  },
  pick({ save: { world, party } }, ledgers) {
    return encode({ ...world, revision: world.revision + 1 }, party, ledgers);
  },
  prepare({ save: { world, party }, view, ledgers }, action) {
    const revision = world.revision + 1;
    if (action.type === 'item') {
      const result = dungeonItemWith(view, action.command, (state, patch) =>
        ({ ok: true, state: { ...state, ...patch, revision } }));
      if (!result.ok) return null;
      const { party: heroes, phase, ...rest } = result.state;
      if (phase !== 'ready' && phase !== 'reward') return null;
      return encode({ ...rest, phase, activeBattle: null, battlefield: null },
        heroes.map(({ heroId, xp, hp }) => ({ heroId, xp, hp })), ledgers);
    }
    const step = planDungeonReadyStep(world, action.command);
    if (!step.ok) return null;
    if (step.kind === 'contact') return { destination: action.command.destination };
    const moved = { ...world, ...step.patch };
    if (step.kind === 'walk') return encode({ ...moved, revision }, party, ledgers);
    const arrival = planDungeonStairArrival(moved, step.direction, world.revision);
    return arrival.ok ? encode({ ...moved, ...arrival.patch, revision }, party, ledgers) : null;
  },
  async enter(rest, destination) {
    const entry = contact(rest, destination);
    if (!entry) return null;
    const { text, revision, id: runId } = rest;
    const { cohort, rules, catalog } = pins;
    const descriptor = { runId, revision, cohort, rules, catalog, checkpoint: hashCanonical(text), slot: entry.slot };
    const issued = await issueL10PlaytestCatalogProof({ kind: 'isolated-l10-battle-proof', text, descriptor, slot: entry.slot });
    const origin = rest.view.stats;
    if (!issued || !origin) return null;
    return { initial: issued.initial, catalog: issued.catalog, battlefield: issued.battlefield,
      tracking: { origin, battle: dungeonProgressStats(rest.view).battlesWon } };
  },
  settle(rest, destination, final, revision, stats) {
    const entry = contact(rest, destination);
    const { world, party } = rest.save;
    const ownership = settleDraughts(world.ownership, final.draughts);
    if (!entry || !ownership || !stats) return null;
    if (final.outcome === 'playerLoss')
      return encode({ ...world, ownership, revision, stats, phase: 'defeat' }, party.map(hero => ({ ...hero, hp: 0 })), rest.ledgers);
    if (final.outcome !== 'playerWin') return null;
    const kind = world.floors[world.depth - 1].descriptor.encounters[entry.slot].selection.kind;
    const ledgers = [], recovered = [];
    for (const [index, hero] of party.entries()) {
      const hp = final.units.find(u => u.side === 'player' && u.defId === hero.heroId)?.hp ?? 0;
      const award = awardClassFeatXp(rest.ledgers[index], HERO_PROGRESSION.awards[kind], hp > 0);
      if (!award.ok) return null;
      const next = projectClassFeatHero({ heroId: hero.heroId, xp: award.ledger.xp, hp }, hero.heroId, dungeonContent.catalog);
      if (!next) return null;
      ledgers.push(award.ledger);
      const healed = next.level > rest.view.party[index].level ? next.maxHp : hp + Math.ceil((next.maxHp - hp) / 4);
      recovered.push({ heroId: hero.heroId, xp: next.xp, hp: hp > 0 ? healed : 0 });
    }
    return encode({ ...world, ...planDungeonContactVictory(world, entry), ownership, revision, stats }, recovered, ledgers);
  },
});
