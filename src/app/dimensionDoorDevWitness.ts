import { projectSyntheticDimensionDoorBattle } from '../domain/classFeatBattle';

/** Test fixture entry only. No app route, storage or ordinary run calls this. */
export function issueDimensionDoorDevWitness(...args:Parameters<typeof projectSyntheticDimensionDoorBattle>) {
  return import.meta.env.DEV===true ? projectSyntheticDimensionDoorBattle(...args) : null;
}
