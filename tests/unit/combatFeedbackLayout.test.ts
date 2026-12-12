import { expect, it } from 'vitest';
import type { CombatFeedback } from '../../src/phaser/abilityPresentation';
import { feedbackLabelY, groupCombatFeedback } from '../../src/phaser/combatFeedbackLayout';

it('preserves single and multi-unit feedback when different lanes already place it separately', () => {
  const outcomes = Object.freeze([
    { unitId:1, kind:'result', text:'Hit · −4' },
    { unitId:1, kind:'defeat', text:'Defeated' },
    { unitId:2, kind:'guard', text:'Guarded' },
    { unitId:3, kind:'result', text:'Miss' },
  ] satisfies CombatFeedback[]);
  expect(groupCombatFeedback(outcomes)).toEqual(outcomes);
});

it('preserves ordered details without mutating input or grouping another unit or lane', () => {
  const outcomes = Object.freeze(([
    { unitId:3, kind:'result', text:'Reflex save succeeds' },
    { unitId:3, kind:'guard', text:'Spike Growth' },
    { unitId:4, kind:'result', text:'Reflex save fails' },
    { unitId:3, kind:'result', text:'−2 HP · 4 absorbed (False Life)' },
    { unitId:4, kind:'result', text:'−7' },
    { unitId:3, kind:'guard', text:'Slowed · next move' },
    { unitId:4, kind:'defeat', text:'Defeated' },
  ] satisfies CombatFeedback[]).map(item=>Object.freeze(item)));
  const before=structuredClone(outcomes);
  expect(groupCombatFeedback(outcomes)).toEqual([
    { unitId:3, kind:'result', text:'Reflex save succeeds\n−2 HP · 4 absorbed (False Life)' },
    { unitId:3, kind:'guard', text:'Spike Growth\nSlowed · next move' },
    { unitId:4, kind:'result', text:'Reflex save fails\n−7' },
    { unitId:4, kind:'defeat', text:'Defeated' },
  ]);
  expect(outcomes).toEqual(before);
});

it.each([0.4, 0.8, 1])('separates tall results and defeat by three screen pixels at scale %s', (viewScale) => {
  const anchorY=230, resultOffset=-54, resultHeight=44, defeatHeight=23, guardHeight=41;
  const result=feedbackLabelY(anchorY,resultOffset,'result',resultHeight,viewScale);
  const defeat=feedbackLabelY(anchorY,resultOffset,'defeat',defeatHeight,viewScale,resultHeight);
  const guard=feedbackLabelY(anchorY,resultOffset,'guard',guardHeight,viewScale);
  expect(result + resultHeight/2).toBe(anchorY+resultOffset);
  expect(((result - resultHeight/2) - (defeat + defeatHeight/2))*viewScale).toBeCloseTo(3);
  expect((guard - guardHeight/2 - anchorY)*viewScale).toBeCloseTo(6);
  // The same offset remains valid when an entire unit stack gets clamped.
  const translated=-17;
  expect(((result+translated - resultHeight/2) - (defeat+translated + defeatHeight/2))*viewScale).toBeCloseTo(3);
});
