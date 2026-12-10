import { describe, expect, it } from 'vitest';
import { CLASS_FEAT_CANDIDATE_VERSION, CLASS_FEAT_TIERS, classFeatCandidates, classFeatSourceLink,
  validateClassFeatCandidates } from '../../src/content/classFeatCandidates';
import { HERO_IDS } from '../../src/content/constants';

const replace = (index: number, patches: object) =>
  classFeatCandidates.map((entry, i) => i === index ? { ...entry, ...patches } : entry);

describe('inactive class feat candidates', () => {
  it('records two distinct choices per hero and even tier, without live ability IDs', () => {
    expect(CLASS_FEAT_CANDIDATE_VERSION).toBe('class-feat-candidates-v1');
    expect(CLASS_FEAT_TIERS).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
    expect(validateClassFeatCandidates(classFeatCandidates)).toEqual([]);
    expect(classFeatCandidates).toHaveLength(60);
    expect(new Set(classFeatCandidates.map(({ id }) => id)).size).toBe(60);
    for (const heroId of HERO_IDS) {
      const entries = classFeatCandidates.filter(entry => entry.heroId === heroId);
      expect(entries.map(({ tier }) => tier)).toEqual(CLASS_FEAT_TIERS.flatMap(tier => [tier, tier]));
      expect(entries.every(({ id, status }) => id.startsWith(`class-feat:${heroId}:`) && status === 'candidate')).toBe(true);
    }
    expect(classFeatCandidates.filter(({ tier }) => tier === 2).map(({ id }) => id)).toEqual([
      'class-feat:fighter:second-wind', 'class-feat:fighter:taunt',
      'class-feat:ranger:mark-target', 'class-feat:ranger:pinning-shot',
      'class-feat:mage:frost-snare', 'class-feat:mage:shield',
    ]);
    expect(classFeatCandidates.some(({ name }) => ['Guarded Strike', 'High Shot', 'Magic Missile'].includes(name))).toBe(false);
  });

  it('records legacy rule references and 3.5e spell ranks separately from hero tier', () => {
    const byId = new Map(classFeatCandidates.map(entry => [entry.id, entry]));
    const wind = byId.get('class-feat:fighter:second-wind')!;
    const cure = byId.get('class-feat:ranger:cure-light-wounds')!;
    const greaterHeroism = byId.get('class-feat:mage:greater-heroism')!;
    const timeStop = byId.get('class-feat:mage:time-stop')!;
    expect(classFeatSourceLink(wind.source)).toBe('docs/signature-abilities.md#fighter-progression-163');
    expect(cure).toMatchObject({ tier: 10, source: { kind: 'spell', rank: 2 } });
    expect(classFeatSourceLink(cure.source)).toBe('https://www.d20srd.org/srd/spells/cureLightWounds.htm');
    expect(greaterHeroism).toMatchObject({ tier: 12, source: { kind: 'spell', rank: 6 } });
    expect(classFeatSourceLink(greaterHeroism.source)).toBe('https://www.d20srd.org/srd/spells/heroismGreater.htm');
    expect(timeStop).toMatchObject({ tier: 20, source: { kind: 'spell', rank: 9 } });
    expect(classFeatSourceLink(timeStop.source)).toBe('https://www.d20srd.org/srd/spells/timeStop.htm');
  });

  it('rejects duplicate IDs even across tiers, wrong owners and uneven tier counts', () => {
    expect(validateClassFeatCandidates(replace(6, { id: classFeatCandidates[0].id }))).toContain('duplicate ID: class-feat:fighter:second-wind');
    expect(validateClassFeatCandidates(replace(0, { heroId: 'ranger' }))).toContain('entry 0: invalid candidate ID for ranger');
    expect(validateClassFeatCandidates(replace(0, { tier: 4 }))).toEqual([
      'fighter level 2: expected exactly two candidates', 'fighter level 4: expected exactly two candidates',
    ]);
  });

  it('rejects unknown classes and tiers and malformed input collections', () => {
    expect(validateClassFeatCandidates(replace(0, { heroId: 'rogue' }))).toContain('entry 0: invalid shape, class or tier');
    expect(validateClassFeatCandidates(replace(0, { tier: 3 }))).toContain('entry 0: invalid shape, class or tier');
    for (const input of [null, classFeatCandidates.slice(1), [...classFeatCandidates, classFeatCandidates[0]], new Array(60)])
      expect(validateClassFeatCandidates(input)).toEqual(['expected 60 candidate entries']);
  });

  it('rejects runtime grants, empty adaptations and invalid source metadata', () => {
    for (const patch of [{ status: 'enabled' }, { name: '' }, { adaptation: ' ' },
      { source: { kind: 'rule', page: 'toString' } }, { source: { kind: 'rule', page: 'rangerLegacy' } }, { source: { kind: 'spell', slug: 'shield', rank: 1 } }])
      expect(validateClassFeatCandidates(replace(0, patch))).toContain('entry 0: invalid candidate metadata');
    for (const source of [{ kind: 'spell', slug: 'shield', rank: 2 }, { kind: 'spell', slug: 'shield', rank: 1.5 },
      { kind: 'spell', slug: '../shield', rank: 1 }, { kind: 'spell', slug: 'shield', rank: 1, live: true }])
      expect(validateClassFeatCandidates(replace(5, { source }))).toContain('entry 5: invalid candidate metadata');
  });
});
