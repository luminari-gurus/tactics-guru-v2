/** Reviewed initial progression slice; cumulative XP, no non-HP stat growth. */
export const HERO_PROGRESSION = {
  version: 1,
  shortRunKinds: ['normal', 'normal', 'boss'],
  thresholds: [0, 60, 180, 360, 600],
  hpPerLevel: { fighter: 6, ranger: 5, mage: 4 },
  awards: { normal: 30, elite: 55, vault: 70, boss: 90 },
} as const;

/** Gains since level 1 from the SRD class tables, by level (docs/class-stat-progression.md). Dungeons apply them
 * only under `class-stats-v1`: changing a number needs a new version. Kept out of HERO_PROGRESSION, whose hash is
 * part of every save's identity. */
export const CLASS_STAT_GAINS = {
  fighter: { accuracy: [0, 1, 2, 3, 4], will: [0, 0, 1, 1, 1] },
  ranger: { accuracy: [0, 1, 2, 3, 4], will: [0, 0, 1, 1, 1] },
  mage: { accuracy: [0, 1, 1, 2, 2], will: [0, 1, 1, 2, 2] },
} as const;

export const SHORT_RUN_KINDS = HERO_PROGRESSION.shortRunKinds;
