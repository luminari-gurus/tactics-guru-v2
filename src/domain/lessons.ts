import { HERO_IDS } from '../content/constants';
import { lessonCatalog, type LessonDef, type LessonId } from '../content/lessons';
import type { ContentCatalog, HeroId } from '../content/types';
import { hasShape, isDenseArray } from './validation';

/** One hero's lesson, kept for the rest of the run (#641). */
export interface DungeonLesson { readonly id: LessonId; readonly heroId: HeroId }
const isLesson = (id: unknown): id is LessonId => typeof id === 'string' && Object.hasOwn(lessonCatalog, id);

/** A known lesson for one of its heroes, whose source encounter has been cleared. */
export function canLearnLesson(id: unknown, heroId: unknown, learned: readonly DungeonLesson[], cleared: ReadonlySet<string>): boolean {
  return isLesson(id) && lessonCatalog[id].heroes.some(hero => hero === heroId) &&
    cleared.has(lessonCatalog[id].source) && !learned.some(lesson => lesson.id === id);
}
/** Lessons nobody has learned yet from encounters this run has cleared. */
export function lessonsOnOffer(learned: readonly DungeonLesson[], cleared: ReadonlySet<string>): LessonDef[] {
  return Object.values(lessonCatalog).filter(lesson => canLearnLesson(lesson.id, lesson.heroes[0], learned, cleared));
}
/** Saved rows must still be earned, so an edited save cannot grant a lesson. */
export function readLessons(value: unknown, cleared: ReadonlySet<string>): readonly DungeonLesson[] | null {
  if (!isDenseArray(value, Object.keys(lessonCatalog).length)) return null;
  const lessons: DungeonLesson[] = [];
  for (const row of value) {
    if (!hasShape(row, ['id', 'heroId']) || !canLearnLesson(row.id, row.heroId, lessons, cleared)) return null;
    lessons.push({ id: row.id as LessonId, heroId: row.heroId as HeroId });
  }
  return lessons;
}
/** Project from the authored catalog each time, so nothing accumulates. */
export function projectLessons(catalog: ContentCatalog, lessons: readonly DungeonLesson[] = []): ContentCatalog {
  if (!lessons.length) return catalog;
  const heroes = { ...catalog.heroes };
  for (const heroId of HERO_IDS) {
    const tactics = lessons.filter(lesson => lesson.heroId === heroId).map(lesson => lessonCatalog[lesson.id].tactic);
    if (tactics.length) heroes[heroId] = { ...heroes[heroId], tactics };
  }
  return { ...catalog, heroes };
}
