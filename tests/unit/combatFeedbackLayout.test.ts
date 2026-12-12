import { expect, it } from 'vitest';
import type { CombatFeedback } from '../../src/phaser/abilityPresentation';
import { displacedFeedbackTexts, feedbackLabelY, fitFeedbackColumns, groupCombatFeedback } from '../../src/phaser/combatFeedbackLayout';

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

it('keeps four ordered save/damage/defeat stacks intact in a short phone board', () => {
  const stacks = [152,116,116,116].map((width,id)=>({id,left:0,right:width,top:0,bottom:57}));
  const columns = fitFeedbackColumns(stacks,294,162,3);
  expect(columns?.map(column=>column.stacks.map(stack=>stack.id))).toEqual([[0,1],[2,3]]);
  expect(columns?.map(({width,height})=>({width,height}))).toEqual([
    {width:152,height:117},{width:116,height:117},
  ]);
  expect(fitFeedbackColumns(stacks,270,162,3)).toBeNull();
  expect(fitFeedbackColumns(stacks,920,700,3)?.map(column=>column.stacks)).toEqual([stacks]);
});

it('leaves a narrow stack alone when packing the first column would not fit the width', () => {
  const stacks=[22,100,81,100].map(width=>({left:0,right:width,top:0,bottom:10}));
  // A greedy break after three rows would demand two 100 px columns.
  const columns=fitFeedbackColumns(stacks,124,34,2);
  expect(columns?.map(column=>column.stacks.map(stack=>stack.right))).toEqual([[22],[100,81,100]]);
});

it('identifies each displaced unit once, retaining distinct same-name targets and every result lane', () => {
  const labels=[
    {unitName:'Mage',unitId:3,kind:'defeat',message:'Defeated'},
    {unitName:'Goblin Grunt',unitId:4,kind:'result',message:'Reflex save fails\n−9'},
    {unitName:'Goblin Grunt',unitId:5,kind:'result',message:'Reflex save succeeds\n−4'},
    {unitName:'Mage',unitId:3,kind:'result',message:'Reflex save fails\n−9'},
    {unitName:'Ranger',unitId:2,kind:'guard',message:'Slowed'},
  ] as const;
  expect(displacedFeedbackTexts(labels,false)).toEqual([
    'Mage #3\nDefeated','Goblin Grunt #4\nReflex save fails\n−9','Goblin Grunt #5\nReflex save succeeds\n−4',
    'Reflex save fails\n−9','Ranger #2\nSlowed',
  ]);
  expect(displacedFeedbackTexts(labels,true)).toEqual([
    'Defeated · Mage #3','Reflex save fails\n−9 · Grunt #4','Reflex save succeeds\n−4 · Grunt #5',
    'Reflex save fails\n−9','Slowed · Ranger #2',
  ]);
  expect(labels.map(({message})=>message)).toEqual([
    'Defeated','Reflex save fails\n−9','Reflex save succeeds\n−4','Reflex save fails\n−9','Slowed',
  ]);
});


it('names a packed defeat on its own row even when the result arrives first', () => {
  const labels=[
    {unitName:'Fighter',unitId:1,kind:'result',message:'Reflex save succeeds\n−4'},
    {unitName:'Mage',unitId:3,kind:'result',message:'Reflex save fails\n−9'},
    {unitName:'Mage',unitId:3,kind:'defeat',message:'Defeated'},
  ] as const;
  expect(displacedFeedbackTexts(labels,false)).toEqual([
    'Fighter #1\nReflex save succeeds\n−4','Reflex save fails\n−9','Mage #3\nDefeated',
  ]);
  expect(displacedFeedbackTexts(labels,true)).toEqual([
    'Reflex save succeeds\n−4 · Fighter #1','Reflex save fails\n−9','Defeated · Mage #3',
  ]);
});
