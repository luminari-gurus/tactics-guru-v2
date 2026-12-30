import { HERO_IDS } from '../content/constants';
import type { HeroId } from '../content/types';
import type { BattleDialogs, DialogChoice } from './dialogs';
import type { FeatPickerOffer } from './featPickerState';
import type { RunSnapshot } from '../domain/runSaveEnvelope';

type EntryBoundary = Pick<FeatPickerOffer, 'mode' | 'runId' | 'revision'> & {
  readonly phase: 'ready' | 'reward' | 'preparation';
};
export interface FeatEntryProjection extends EntryBoundary {
  readonly kind: 'opt-in-local-feats' | 'issued-dungeon-feats';
  /** One oldest outstanding pick per eligible hero, with implemented options only. */
  readonly offers: readonly FeatPickerOffer[];
}
type PickerDialog = Pick<BattleDialogs, 'showChoices'>;
export interface FeatEntryPort {
  readonly issuedDungeon?: true;
  readonly ranked?: true;
  learnedLabel?(hero: HeroId): string | null;
  /** Trusted host projection; never inferred from legacy progress, a route or a save label. */
  read(): FeatEntryProjection | null;
  open(offer: FeatPickerOffer, returnFocus: () => HTMLElement | null): void;
}
interface PickerEntry {
  readonly offers: readonly FeatPickerOffer[];
  readonly pending: number;
}

export function readFeatEntry(port: FeatEntryPort | undefined, boundary: EntryBoundary): PickerEntry | null {
  if (!port) return null;
  try {
    const entry = port.read();
    if (!entry || entry.kind !== (boundary.mode === 'issued-dungeon' ? 'issued-dungeon-feats' : 'opt-in-local-feats') || entry.mode !== boundary.mode || entry.runId !== boundary.runId ||
        entry.revision !== boundary.revision || entry.phase !== boundary.phase) return null;
    const heroes = new Set<HeroId>();
    const offers: FeatPickerOffer[] = [];
    // Fresh short runs can reach only the first feat tier before the boss.
    const maxTier = boundary.mode === 'short-run' ? 2 : 20;
    for (const offer of entry.offers) {
      if (offer.mode !== boundary.mode || offer.runId !== boundary.runId || offer.revision !== boundary.revision ||
          !HERO_IDS.includes(offer.heroId) || heroes.has(offer.heroId) ||
          !Number.isSafeInteger(offer.tier) || offer.tier < 2 || offer.tier > maxTier || offer.tier % 2 ||
          !Number.isSafeInteger(offer.remaining) || offer.remaining < 1 ||
          offer.remaining > 1 + (maxTier - offer.tier) / 2) return null;
      // The picker identifies previews and commits by ID; two display cards
      // must never point to one indistinguishable choice.
      const ids = new Set<string>();
      for (const card of offer.cards) {
        if (!Number.isSafeInteger(card.tier) || card.tier < 2 || card.tier > offer.tier || card.tier % 2 ||
            typeof card.id !== 'string' || !card.id.trim() || ids.has(card.id)) return null;
        ids.add(card.id);
      }
      heroes.add(offer.heroId);
      if (offer.cards.length) offers.push(offer);
    }
    return offers.length ? { offers, pending: offers.reduce((sum,offer)=>sum+offer.remaining,0) } : null;
  } catch { return null; }
}

export function readDungeonFeatEntry(port: FeatEntryPort | undefined, state: { readonly id: string; readonly revision: number;
  readonly phase: string; readonly activeBattle: unknown }, ownsRanked: () => boolean): PickerEntry | null {
  if (!port || (state.phase !== 'ready' && state.phase !== 'reward') || state.activeBattle !== null || ownsRanked() !== (port.ranked === true)) return null;
  return readFeatEntry(port, { mode:port.issuedDungeon ? 'issued-dungeon' : 'local-dungeon', runId:state.id, revision:state.revision, phase:state.phase });
}

/** The tagged save revision is independent of the old encounter/loot counters. */
export interface ShortRunFeatEntryPort extends FeatEntryPort {
  readBoundary(): { readonly mode: 'short-run'; readonly runId: string; readonly seed: number; readonly encounterIndex: number;
    readonly phase: 'preparation' | 'reward'; readonly revision: number } | null;
}

export function readShortRunFeatEntry(port: ShortRunFeatEntryPort | undefined, snapshot: RunSnapshot): PickerEntry | null {
  if (!port || snapshot.activeBattle !== null) return null;
  const { run } = snapshot.items;
  // Only the second victory's reward, or preparation for the final encounter.
  const phase = run.phase === 'reward' && run.encounterIndex === 1 ? 'reward'
    : run.phase === 'battle' && run.encounterIndex === 2 ? 'preparation' : null;
  if (!phase) return null;
  try {
    const boundary = port.readBoundary();
    if (!boundary || boundary.mode !== 'short-run' || boundary.runId !== run.id || boundary.seed !== run.seed ||
        boundary.encounterIndex !== run.encounterIndex || boundary.phase !== phase ||
        !Number.isSafeInteger(boundary.revision) || boundary.revision < run.revision) return null;
    return readFeatEntry(port, { mode:'short-run',runId:run.id,phase,revision:boundary.revision });
  } catch { return null; }
}

export function pendingFeatLabel(count: number) { return `${count} pending feat ${count === 1 ? 'pick' : 'picks'}`; }

export function launchFeatEntry(dialogs: PickerDialog, port: FeatEntryPort, latest: () => PickerEntry | null,
  returnFocus: () => HTMLElement | null, hero?: HeroId) {
  const missing = () => dialogs.showChoices('Feat picks unavailable','No feat pick is currently available.',[
    { id:'feat-entry-close',label:'Close',run:()=>{} },
  ],()=>{},{focusTitle:true,returnFocus});
  const chooseHero = (id: HeroId) => {
    const choice = latest()?.offers.find(offer=>offer.heroId===id);
    if (choice) port.open(choice,returnFocus);
    else missing();
  };
  if (hero) { chooseHero(hero); return; }
  const entry = latest();
  if (!entry) { missing(); return; }
  const choices: DialogChoice[] = entry.offers.map(({heroId,heroLabel,remaining})=>({
    id:`feat-entry-${heroId}`, label:`${heroLabel}: ${pendingFeatLabel(remaining)}`, keepOpen:true,run:()=>chooseHero(heroId),
  }));
  choices.push({id:'feat-entry-close',label:'Not now',run:()=>{}});
  dialogs.showChoices('Choose feats','Select a hero to review their oldest available pick.',choices,()=>{},{focusTitle:true,returnFocus});
}
