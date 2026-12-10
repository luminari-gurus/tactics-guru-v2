import type { HeroId } from '../content/types';

export interface FeatPickerCard {
  readonly id: string;
  readonly label: string;
  readonly tier: number;
  readonly effect: string;
  readonly kind: 'Active' | 'Passive';
  readonly timing: string;
  readonly targeting?: string;
  readonly limits?: string;
}
export interface FeatPickerOffer {
  readonly runId: string;
  readonly revision: number;
  readonly mode: 'short-run' | 'local-dungeon';
  readonly heroId: HeroId;
  readonly heroLabel: string;
  readonly tier: number;
  readonly remaining: number;
  /** Already qualified by the caller. Design-only candidates must not be presented. */
  readonly cards: readonly FeatPickerCard[];
}
export interface FeatPickerPort {
  /** Refused = confirmed no write with the offer still valid; changed eligibility is stale. */
  confirm(choice: { readonly mode: FeatPickerOffer['mode']; readonly runId: string; readonly revision: number;
    readonly heroId: HeroId; readonly earnedTier: number; readonly candidateId: string }):
    Promise<'saved' | 'refused' | 'stale' | 'uncertain'>;
  read(): Promise<FeatPickerOffer | null>;
}
interface FeatPickerState {
  readonly offer: FeatPickerOffer | null;
  readonly draft: string | null;
  readonly phase: 'ready' | 'saving' | 'checking' | 'unverified';
  readonly message: string;
}

function qualifies(before: FeatPickerOffer | null, after: FeatPickerOffer | null, draft: string | null): boolean {
  return !!before && !!after && after.mode === before.mode && after.runId === before.runId &&
    after.heroId === before.heroId && after.tier === before.tier && after.cards.some(card => card.id === draft);
}

export function createFeatPickerState(initial: FeatPickerOffer | null, port: FeatPickerPort,
  render: (state: FeatPickerState) => void) {
  let state: FeatPickerState = { offer: initial, draft: null, phase: 'ready', message: initial ? '' : 'No feat pick is available.' };
  let closed = false, acceptedRevision = 0;
  function publish(next: FeatPickerState) {
    state = next;
    if (!closed) render(state);
  }
  const busy = () => state.phase === 'saving' || state.phase === 'checking';
  const pick = (id: string) => {
    if (closed || state.phase !== 'ready' || !state.offer?.cards.some(card => card.id === id)) return;
    publish({ ...state, draft: id });
  };
  async function refresh(trigger: 'saved' | 'stale' | 'uncertain', learned?: string) {
    const { offer: before, draft: oldDraft } = state;
    publish({ ...state, phase: 'checking', message: learned ? `Learned ${learned}. Checking for another pick…` : 'Checking the saved choices…' });
    try {
      const updated = await port.read();
      const offer = before && updated && updated.mode === before.mode && updated.runId === before.runId &&
        updated.heroId === before.heroId ? updated : null;
      if (before && offer && offer.revision < Math.max(before.revision, acceptedRevision))
        throw Error('Save projection is not current');
      const draft = trigger !== 'saved' && qualifies(before, offer, oldDraft) ? oldDraft : null;
      const message = learned ? `Learned ${learned}.`
        : draft ? 'Save checked. Review your selection before confirming again.'
        : offer ? 'The previous selection is no longer available. Choose from the current options.'
        : 'No feat pick is currently available.';
      publish({ offer, draft, phase: 'ready', message });
    } catch {
      publish({ ...state, phase: 'unverified', message: learned ? `Learned ${learned}. Could not refresh; check the save again.`
        : 'Could not check the save. Check again before retrying.' });
    }
  }
  async function confirm() {
    const { offer, draft } = state;
    const card = offer?.cards.find(option => option.id === draft);
    if (closed || state.phase !== 'ready' || !offer || !card) return;
    publish({ ...state, phase: 'saving', message: 'Saving your choice…' });
    let outcome: Awaited<ReturnType<FeatPickerPort['confirm']>>;
    try { outcome = await port.confirm({ mode: offer.mode, runId: offer.runId, revision: offer.revision,
      heroId: offer.heroId, earnedTier: offer.tier, candidateId: card.id }); }
    catch { outcome = 'uncertain'; }
    if (closed) return;
    if (outcome === 'saved') {
      // A confirmed next offer must start unselected even if the same option reappears.
      acceptedRevision = offer.revision + 1;
      state = { ...state, draft: null };
      return refresh('saved', card.label);
    }
    if (outcome === 'stale') return refresh('stale');
    if (outcome === 'refused') publish({ ...state, phase: 'ready', message: 'Could not save. Your choice remains unconfirmed.' });
    else publish({ ...state, phase: 'unverified', message: 'Could not verify the save. Check it before retrying.' });
  }

  return { redraw: () => { if (!closed) render(state); }, pick, confirm, check: () => !closed && state.phase === 'unverified' ? refresh('uncertain') : undefined,
    canDismiss: () => !busy(), close: () => { closed = true; } };
}
