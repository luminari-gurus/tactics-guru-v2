/** Encounter kinds, kept dependency-free so telemetry can allowlist them without loading dungeon content. */
export const ENCOUNTER_KINDS = ['normal', 'elite', 'vault', 'boss'] as const;
export type EncounterKind = typeof ENCOUNTER_KINDS[number];
