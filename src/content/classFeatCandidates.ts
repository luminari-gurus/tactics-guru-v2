import { HERO_IDS } from './constants';
import type { HeroId } from './types';
import { hasShape, isDenseArray } from '../domain/validation';

// Design data only. Do not import into shipped catalogs, progression, saves or replay pins.
export const CLASS_FEAT_CANDIDATE_VERSION = 'class-feat-candidates-v1';
export const CLASS_FEAT_TIERS = [2, 4, 6, 8, 10, 12, 14, 16, 18, 20] as const;
type Tier = (typeof CLASS_FEAT_TIERS)[number];
type CandidateId = `class-feat:${HeroId}:${string}`;
type SpellRank = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

const rulePages = {
  feat: 'https://www.d20srd.org/srd/feats.htm',
  actions: 'https://www.d20srd.org/srd/combat/actionsInCombat.htm',
  special: 'https://www.d20srd.org/srd/combat/specialAttacks.htm',
  ready: 'https://www.d20srd.org/srd/combat/specialInitiativeActions.htm',
  ranger: 'https://www.d20srd.org/srd/classes/ranger.htm',
  volley: 'https://www.d20srd.org/srd/psionic/psionicFeats.htm#greaterManyshot',
  fighterLegacy: 'docs/signature-abilities.md#fighter-progression-163',
  rangerLegacy: 'docs/signature-abilities.md#ranger-progression-164',
  mageLegacy: 'docs/signature-abilities.md#mage-progression-165',
} as const;
type RulePage = keyof typeof rulePages;
type CandidateSource =
  | { readonly kind: 'rule'; readonly page: RulePage }
  | { readonly kind: 'spell'; readonly slug: string; readonly rank: SpellRank };

export interface ClassFeatCandidate {
  readonly id: CandidateId;
  readonly heroId: HeroId;
  /** Earliest eligible hero level, not an SRD spell rank or prerequisite. */
  readonly tier: Tier;
  readonly name: string;
  readonly source: CandidateSource;
  readonly adaptation: string;
  /** A design candidate, even if a legacy action with this name already exists. */
  readonly status: 'candidate';
}

/** Return an SRD URL or a repository-root-relative legacy rule reference. */
export function classFeatSourceLink(source: CandidateSource): string {
  return source.kind === 'rule' ? rulePages[source.page] : `https://www.d20srd.org/srd/spells/${source.slug}.htm`;
}

type Draft = Omit<ClassFeatCandidate, 'id' | 'heroId' | 'tier' | 'status'> & { readonly slug: string };
const rule = (slug: string, name: string, page: RulePage, adaptation: string): Draft =>
  ({ slug, name, source: { kind: 'rule', page }, adaptation });
const spell = (slug: string, name: string, spellSlug: string, rank: SpellRank, adaptation: string): Draft =>
  ({ slug, name, source: { kind: 'spell', slug: spellSlug, rank }, adaptation });
type Pair = readonly [Draft, Draft];

// Candidate IDs deliberately use explicit slugs rather than display names.
const pairs = {
  2: {
    fighter: [rule('second-wind', 'Second Wind', 'fighterLegacy', 'Existing self-heal; make it a choice, not an automatic grant.'),
      rule('taunt', 'Taunt', 'fighterLegacy', 'Existing short-range distraction; make it a choice.')],
    ranger: [rule('mark-target', 'Mark Target', 'rangerLegacy', 'Existing shared aiming aid; make it a choice.'),
      rule('pinning-shot', 'Pinning Shot', 'rangerLegacy', 'Existing movement block; make it a choice.')],
    mage: [rule('frost-snare', 'Frost Snare', 'mageLegacy', 'Existing control spell; make it a choice rather than an automatic grant.'),
      spell('shield', 'Shield', 'shield', 1, 'Short-lived defense with explicit Magic Missile interaction, not extra HP.')],
  },
  4: {
    fighter: [rule('power-attack', 'Power Attack', 'feat', 'Bound the accuracy-for-damage exchange to the selected strike.'),
      rule('total-defense', 'Total Defense', 'actions', 'Spend an action on a temporary dodge benefit; do not combine with an attack.')],
    ranger: [rule('point-blank-shot', 'Point Blank Shot', 'feat', 'Reward near-range bow attacks without removing minimum-range rules.'),
      rule('rapid-shot', 'Rapid Shot', 'feat', 'Use one stationary command for extra arrows with reduced accuracy.')],
    mage: [spell('scorching-ray', 'Scorching Ray', 'scorchingRay', 2, 'Bound rays and resolve their attack rolls and fire damage in order.'),
      spell('false-life', 'False Life', 'falseLife', 2, 'Temporary HP pool, not permanent HP or post-battle healing.')],
  },
  6: {
    fighter: [rule('cleave', 'Cleave', 'feat', 'Give a bounded follow-up after a melee defeat if a second legal target exists.'),
      rule('driving-bash', 'Driving Bash', 'special', 'Translate bull rush to a legal short push with collision and occupancy checks.')],
    ranger: [rule('manyshot', 'Manyshot', 'feat', 'Several arrows at one target in one action with explicit penalties.'),
      spell('entangle', 'Entangle', 'entangle', 1, 'Use a small terrain-sensitive area that slows or restrains creatures.')],
    mage: [spell('fireball', 'Fireball', 'fireball', 3, 'Preview a bounded blast, including allies; use a save for reduced damage.'),
      spell('haste', 'Haste', 'haste', 3, 'Short mobility/combat benefit; no extra turns or unrestricted actions.')],
  },
  8: {
    fighter: [rule('weapon-specialization', 'Weapon Specialization', 'feat', 'Apply the damage bonus only to qualified weapon attacks.'),
      rule('tripping-strike', 'Tripping Strike', 'special', 'Translate trip to short-lived prone with explicit eligible targets.')],
    ranger: [spell('barkskin', 'Barkskin', 'barkskin', 2, 'Temporary natural armor enhancement; define stacking with gear.'),
      spell('spike-growth', 'Spike Growth', 'spikeGrowth', 2, 'Small hazardous area with movement-triggered damage and slowdown.')],
    mage: [spell('ice-storm', 'Ice Storm', 'iceStorm', 4, 'Bound the mixed damage and temporary difficult terrain.'),
      spell('solid-fog', 'Solid Fog', 'solidFog', 4, 'Translate the fog to finite obscuration and movement impedance.')],
  },
  10: {
    fighter: [rule('improved-critical', 'Improved Critical', 'feat', 'Expand qualified critical threat, not all attacks or automatic-hit spells.'),
      rule('spring-attack', 'Spring Attack', 'feat', 'Split one existing move budget around one legal melee strike.')],
    ranger: [rule('far-shot', 'Far Shot', 'feat', 'Increase High Shot’s maximum range from five to six tiles; no prerequisite or wider control shots.'),
      spell('cure-light-wounds', 'Cure Light Wounds', 'cureLightWounds', 2, 'Bound healing of a living target; not revival or free healing outside battle.')],
    mage: [spell('cone-of-cold', 'Cone of Cold', 'coneOfCold', 5, 'Preview an oriented cold cone with reduced damage on a save.'),
      spell('wall-of-force', 'Wall of Force', 'wallOfForce', 5, 'Create a bounded temporary barrier without invalidating the board.')],
  },
  12: {
    fighter: [rule('greater-weapon-specialization', 'Greater Weapon Specialization', 'feat', 'Provide a greater qualified weapon bonus without requiring or double-counting an earlier pick.'),
      rule('disarming-strike', 'Disarming Strike', 'special', 'Temporarily impede eligible weapon attacks without modifying owned equipment.')],
    ranger: [rule('improved-precise-shot', 'Improved Precise Shot', 'feat', 'Reduce supported cover penalties without shooting through opaque walls.'),
      spell('cure-moderate-wounds', 'Cure Moderate Wounds', 'cureModerateWounds', 3, 'Heal more than the earlier cure with explicit encounter limits.')],
    mage: [spell('chain-lightning', 'Chain Lightning', 'chainLightning', 6, 'Use bounded secondary targets, stable order and diminished secondary damage.'),
      spell('greater-heroism', 'Greater Heroism', 'heroismGreater', 6, 'Temporary morale benefits and temporary HP with no permanent stat boost.')],
  },
  14: {
    fighter: [rule('great-cleave', 'Great Cleave', 'feat', 'Allow multiple earned follow-ups within a finite resolution budget.'),
      rule('combat-reflexes', 'Combat Reflexes', 'feat', 'Translate extra opportunity attacks to bounded reactions; no extra turns.')],
    ranger: [rule('camouflage', 'Camouflage', 'ranger', 'Qualify concealment in natural terrain without a full skill system.'),
      spell('wind-wall', 'Wind Wall', 'windWall', 2, 'Use a short barrier against eligible projectiles, not unconditional immunity.')],
    mage: [spell('delayed-blast-fireball', 'Delayed Blast Fireball', 'delayedBlastFireball', 7, 'Reserve a warned area and resolve damage at a fixed later boundary.'),
      spell('spell-turning', 'Spell Turning', 'spellTurning', 7, 'Reflect eligible targeted spells with bounded uses and no reflection loops.')],
  },
  16: {
    fighter: [rule('whirlwind-attack', 'Whirlwind Attack', 'feat', 'One bounded action against each legal adjacent enemy.'),
      rule('overrunning-assault', 'Overrunning Assault', 'special', 'Cross a contested cell under explicit movement and fall-through rules.')],
    ranger: [spell('freedom-of-movement', 'Freedom of Movement', 'freedomOfMovement', 4, 'Prevent or clear supported movement restrictions for a limited duration.'),
      spell('cure-serious-wounds', 'Cure Serious Wounds', 'cureSeriousWounds', 4, 'Offer the strongest ranger cure without overriding defeat state.')],
    mage: [spell('polar-ray', 'Polar Ray', 'polarRay', 8, 'A high-impact cold ray with an attack roll and capped damage.'),
      spell('greater-shout', 'Greater Shout', 'shoutGreater', 8, 'An oriented sonic burst with a bounded, save-dependent disruption effect.')],
  },
  18: {
    fighter: [rule('relentless-assault', 'Relentless Assault', 'actions', 'Adapt a stationary three-strike full attack with declining bonuses.'),
      rule('readied-intercept', 'Readied Intercept', 'ready', 'Use a declared movement trigger; resolve at most one bounded interruption.')],
    ranger: [rule('hide-in-plain-sight', 'Hide in Plain Sight', 'ranger', 'Use supported natural terrain and brief targeting restrictions, not invulnerability.'),
      spell('summon-natures-ally-iv', "Summon Nature's Ally IV", 'summonNaturesAllyIV', 4, 'Cap summon count and duration with deterministic placement and turns.')],
    mage: [spell('meteor-swarm', 'Meteor Swarm', 'meteorSwarm', 9, 'Preview and bound multiple impacts, shared targets and explosive area damage.'),
      spell('foresight', 'Foresight', 'foresight', 9, 'Use encounter-visible defensive anticipation, not hidden knowledge or RNG changes.')],
  },
  20: {
    fighter: [rule('fourfold-assault', 'Fourfold Assault', 'actions', 'Adapt a stationary four-strike full attack with declining bonuses.'),
      rule('guardian-circle', 'Guardian Circle', 'ready', 'Adapt readying a nearby-protection counter; no unbounded reaction chains.')],
    ranger: [rule('master-volley', 'Master Volley', 'volley', 'Adapt Greater Manyshot to a bounded allocation of separately resolved arrows.'),
      rule('master-hunter', 'Master Hunter', 'ranger', 'Adapt the level-20 favored-enemy improvement with explicit creature eligibility.')],
    mage: [spell('time-stop', 'Time Stop', 'timeStop', 9, 'A bounded setup opportunity, without direct damage to stopped creatures.'),
      spell('prismatic-sphere', 'Prismatic Sphere', 'prismaticSphere', 9, 'A bounded multistage defense; avoid unavoidable lethal or indefinite states.')],
  },
} as const satisfies Record<Tier, Record<HeroId, Pair>>;

export const classFeatCandidates: readonly ClassFeatCandidate[] = CLASS_FEAT_TIERS.flatMap(tier =>
  HERO_IDS.flatMap(heroId => pairs[tier][heroId].map(({ slug, ...draft }): ClassFeatCandidate =>
    ({ ...draft, heroId, tier, id: `class-feat:${heroId}:${slug}`, status: 'candidate' }))));

const keys = ['id', 'heroId', 'tier', 'name', 'source', 'adaptation', 'status'];
const stableSlug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
function validSource(source: unknown, hero: HeroId, tier: Tier): boolean {
  if (hasShape(source, ['kind', 'page']) && source.kind === 'rule') {
    const page = source.page;
    return typeof page === 'string' && Object.hasOwn(rulePages, page) &&
      (!page.endsWith('Legacy') || page === `${hero}Legacy`);
  }
  if (!hasShape(source, ['kind', 'slug', 'rank']) || source.kind !== 'spell' ||
      typeof source.slug !== 'string' || !/^[a-z][A-Za-z0-9]*$/.test(source.slug) ||
      typeof source.rank !== 'number' || !Number.isInteger(source.rank)) return false;
  // Check source rank, not ability scores or slots. Ranger gates include bonus-slot
  // levels, rounded up to the next even tier (rank 3 starts at tabletop level 11).
  const rankLimit = {
    fighter: 0,
    ranger: [4, 8, 12, 14].filter(level => tier >= level).length,
    mage: Math.min(9, tier / 2),
  }[hero];
  return source.rank >= 1 && source.rank <= rankLimit;
}

export function validateClassFeatCandidates(input: unknown): readonly string[] {
  const length = CLASS_FEAT_TIERS.length * HERO_IDS.length * 2;
  if (!isDenseArray(input, length) || input.length !== length)
    return [`expected ${length} candidate entries`];

  const errors: string[] = [];
  const ids = new Set<string>();
  const counts = new Map<string, number>();
  for (const [index, row] of input.entries()) {
    if (!hasShape(row, keys) || !HERO_IDS.some(hero => hero === row.heroId) ||
        !CLASS_FEAT_TIERS.some(tier => tier === row.tier)) {
      errors.push(`entry ${index}: invalid shape, class or tier`);
      continue;
    }
    const hero = row.heroId as HeroId;
    const tier = row.tier as Tier;
    const prefix = `class-feat:${hero}:`;
    if (typeof row.id !== 'string' || !row.id.startsWith(prefix) || !stableSlug.test(row.id.slice(prefix.length)))
      errors.push(`entry ${index}: invalid candidate ID for ${hero}`);
    else {
      if (ids.has(row.id)) errors.push(`duplicate ID: ${row.id}`);
      ids.add(row.id);
    }
    if (row.status !== 'candidate' || typeof row.name !== 'string' || !row.name.trim() ||
        typeof row.adaptation !== 'string' || !row.adaptation.trim() || !validSource(row.source, hero, tier))
      errors.push(`entry ${index}: invalid candidate metadata`);
    const band = `${hero}:${tier}`;
    counts.set(band, (counts.get(band) ?? 0) + 1);
  }
  for (const hero of HERO_IDS) for (const tier of CLASS_FEAT_TIERS)
    if (counts.get(`${hero}:${tier}`) !== 2) errors.push(`${hero} level ${tier}: expected exactly two candidates`);
  return errors;
}
