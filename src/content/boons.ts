import type { HeroId, HeroTactic } from './types.ts';

export type LessonId = 'lesson:formation_fighting' | 'lesson:exploit_opening';
/** A run-only tactic one hero can learn after beating the encounter that uses it (#641). */
export interface LessonDef {
  readonly id: LessonId;
  readonly label: string;
  readonly effect: string;
  /** Encounter composition that must be cleared first. */
  readonly source: string;
  readonly sourceLabel: string;
  readonly tactic: HeroTactic;
  readonly heroes: readonly HeroId[];
}
export const lessonCatalog: Readonly<Record<LessonId, LessonDef>> = {
  'lesson:formation_fighting': {
    id: 'lesson:formation_fighting', label: 'Formation Fighting',
    effect: '+1 accuracy while a living ally stands on an adjacent tile (not diagonal).',
    source: 'hobgoblin_formation_v1', sourceLabel: 'the Hobgoblin formation',
    tactic: 'formationFighting', heroes: ['fighter', 'ranger'],
  },
  'lesson:exploit_opening': {
    id: 'lesson:exploit_opening', label: 'Exploit Opening',
    effect: '+1 accuracy against an enemy that is Taunted, Pinned or Snared.',
    source: 'forest_ruins_shaman_v1', sourceLabel: 'the Goblin Shaman’s ruins',
    tactic: 'exploitOpening', heroes: ['fighter', 'ranger'],
  },
};
