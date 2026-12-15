import { projectSyntheticConeOfColdBattle } from '../domain/classFeatBattle';

/** Test fixture entry only. No app route, storage, or ordinary run calls this. */
export function issueConeOfColdDevWitness(...args:Parameters<typeof projectSyntheticConeOfColdBattle>) {
  return import.meta.env.DEV===true ? projectSyntheticConeOfColdBattle(...args) : null;
}
