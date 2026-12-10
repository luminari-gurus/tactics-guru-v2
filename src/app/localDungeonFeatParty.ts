import { dungeonContent } from '../content/dungeon';
import { admitClassFeatCombatOption, projectLocalDungeonFeatParty } from '../domain/classFeatBattle';
import { commitClassFeatChoice } from '../domain/classFeatChoice';
import { CLASS_FEAT_XP_THRESHOLDS, nextClassFeatOffer } from '../domain/classFeatProgression';
import { decodeClassFeatSave } from '../domain/classFeatSaveEnvelope';
import { FloorCache, type DungeonState } from '../domain/dungeon';
import type { LocalDungeonFeatScope } from '../domain/localDungeonFeatEnvelope';
import { localDungeonFeatContext, localDungeonFeatTestChoiceAuthority, localDungeonFeatTestRevisions,
  type LocalFeatStorage, type LocalFeatTestGrant } from '../persistence/localDungeonFeatAuthority';
import { openLocalDungeonFeatTestEncounter } from '../persistence/localDungeonFeatEncounter';
import type { BattleDialogs } from '../ui/dialogs';
import { renderDungeon, type DungeonPresentationMap, type DungeonPresentationSession } from '../ui/dungeon';
import { DungeonMap } from '../ui/dungeonMap';
import { openFeatPicker } from '../ui/featPicker';
import type { FeatEntryPort, FeatEntryProjection } from '../ui/featPickerEntry';
import type { FeatPickerCard, FeatPickerOffer } from '../ui/featPickerState';

const previewCards: Readonly<Record<string, Omit<FeatPickerCard, 'id' | 'label' | 'tier' | 'kind'>>> = Object.freeze({
  'class-feat:fighter:second-wind': {
    effect:'Restore up to 4 + your power in missing HP.',
    timing:'One action.', targeting:'Fighter only.', limits:'Once per battle; cannot revive.',
  },
  'class-feat:fighter:taunt': {
    effect:'An enemy must target the Fighter with hostile actions until its next turn ends.',
    timing:'One action.', targeting:'One adjacent living enemy in line of sight.', limits:'No damage or movement block.',
  },
  'class-feat:ranger:mark-target': {
    effect:'The next player attack roll against this enemy gains +2 accuracy and consumes the mark, even on a miss.',
    timing:'One action.', targeting:'One living enemy 2–5 tiles away in line of sight.', limits:'Does not affect automatic hits.',
  },
  'class-feat:ranger:pinning-shot': {
    effect:'Stop the enemy’s ordinary movement until its next turn ends.',
    timing:'One action.', targeting:'One living enemy 2–5 tiles away in line of sight.', limits:'No damage; the enemy can still attack.',
  },
  'class-feat:mage:frost-snare': {
    effect:'Stop the enemy’s ordinary movement until its next turn ends.',
    timing:'One action.', targeting:'One living enemy 2–4 tiles away in line of sight.', limits:'No damage; the enemy can still attack.',
  },
  'class-feat:mage:shield': {
    effect:'Gain +4 shield armor class and block Magic Missile until the start of your second subsequent turn.',
    timing:'One action.', targeting:'Mage only.', limits:'Once per battle; does not stack.',
  },
});
const { catalog } = dungeonContent;
type View = { root: HTMLElement; dialogs: BattleDialogs; tools: HTMLElement; map?: DungeonPresentationMap };
type Activity = 'resting' | 'preview' | 'settling' | 'confirming' | 'uncertain' | 'closed';
const mountedStores = new WeakSet<LocalFeatStorage>();

/**
 * Explicit development-only mount. No URL, storage preference or legacy
 * DungeonSession can mint this host. The preview's movement/combat is separate
 * from this screen; all other production commands are inspection-only here.
 */
export function mountLocalDungeonFeatTestParty(view: View, storage: LocalFeatStorage, expected: LocalDungeonFeatScope,
  granted?: LocalFeatTestGrant) {
  if (import.meta.env.DEV !== true || !granted || mountedStores.has(storage)) return null;
  const scope = Object.freeze({ ...expected });
  const revisions = localDungeonFeatTestRevisions(storage, scope);
  const origin = revisions?.read();
  if (!revisions || !origin) return null;
  const writer = revisions, seed = origin.seed, { root, dialogs, tools } = view;
  const cache = new FloorCache();
  let activity: Activity = 'resting';
  let rendered: DungeonState;
  const hasGrant = () => {
    try { return import.meta.env.DEV === true && granted(scope, seed) === true; }
    catch { return false; }
  };
  const current = () => {
    if (activity === 'closed' || !hasGrant()) return null;
    const read = writer.read();
    return read && read.state.world.depth===1 && read.state.party.every(hero=>hero.xp < CLASS_FEAT_XP_THRESHOLDS[2]) ? read : null;
  };
  const option: NonNullable<ReturnType<typeof localDungeonFeatTestChoiceAuthority>>['admitOption'] = (context, hero, id, text) =>
    Object.hasOwn(previewCards,id) && (activity === 'resting' || activity === 'confirming') && hasGrant()
      ? admitClassFeatCombatOption({ ...scope, revision:context.revision },context,catalog,hero,id,text) : 'inactive';
  const authority = localDungeonFeatTestChoiceAuthority(storage, scope, {
    localOnly: () => (activity === 'resting' || activity === 'confirming') && current() !== null,
    option,
  });
  if (!authority) return null;
  const choices = authority;
  if (!current() || mountedStores.has(storage)) return null;
  const ownMap = view.map ? null : new DungeonMap(()=>{},()=>true,false);
  const map = view.map ?? ownMap!;
  const source = (read: NonNullable<ReturnType<typeof current>>) => ({
    checkpoint:read.checkpoint, context:localDungeonFeatContext(scope, read.state), phase:read.state.world.phase,
    hasActiveBattle:false, featText:read.state.featText, party:read.state.party,
  });
  function offers(): { checkpoint: string; projection: FeatEntryProjection } | null {
    if (activity !== 'resting') return null;
    const read = current();
    if (!read) return null;
    const { context, phase, featText } = source(read);
    const ledgers = decodeClassFeatSave(featText, context);
    if (!ledgers.ok) return null;
    const { mode, runId, revision } = context;
    const available: FeatPickerOffer[] = [];
    for (const ledger of ledgers.ledgers) {
      const pick = nextClassFeatOffer(ledger);
      // Require both reviewed L2 options for this hero, not just an admitted card.
      if (pick?.earnedTier !== 2 || pick.options.length !== 2 ||
          !pick.options.every(({id})=>option(context,ledger.heroId,id,featText)==='admitted')) continue;
      const heroId = ledger.heroId;
      available.push({ mode, runId, revision, heroId, heroLabel:heroId[0].toUpperCase()+heroId.slice(1), tier:2, remaining:1,
        cards:pick.options.map(({id,name,tier})=>({ id, label:name, tier, kind:'Active', ...previewCards[id] })) });
    }
    return { checkpoint:read.checkpoint, projection:{ kind:'opt-in-local-feats', mode, runId, revision, phase, offers:available } };
  }
  function setActivity(next: Activity) {
    if (activity !== 'closed') activity = next;
  }
  const port: FeatEntryPort = {
    read:()=>offers()?.projection ?? null,
    open(offer, returnFocus) {
      const hero = offer.heroId;
      const fresh = () => {
        const latest = offers(), heroOffer = latest?.projection.offers.find(item=>item.heroId===hero);
        return heroOffer && latest ? { offer:heroOffer, checkpoint:latest.checkpoint } : null;
      };
      const initial = fresh();
      if (!initial || offer.mode!==initial.offer.mode || offer.runId!==initial.offer.runId ||
          offer.revision!==initial.offer.revision || offer.tier!==initial.offer.tier) return;
      let reviewedCheckpoint = initial.checkpoint;
      openFeatPicker(dialogs,initial.offer,{
        async confirm(choice) {
          const latest = fresh(), approved = latest?.offer;
          if (!latest || latest.checkpoint!==reviewedCheckpoint || !approved ||
              choice.mode!==approved.mode || choice.runId!==approved.runId || choice.heroId!==approved.heroId ||
              choice.revision!==approved.revision || choice.earnedTier!==approved.tier ||
              !approved.cards.some(card=>card.id===choice.candidateId)) return 'stale';
          setActivity('confirming');
          render();
          const checkpoint = reviewedCheckpoint;
          const result = await commitClassFeatChoice({ ...choices, async read() {
            const candidate = await choices.read();
            return candidate?.checkpoint===checkpoint ? candidate : null;
          } },choice);
          setActivity(!result.ok && result.reason==='writeUncertain' ? 'uncertain' : 'resting');
          render();
          return result.ok ? 'saved' : result.reason==='writeUncertain' ? 'uncertain'
            : result.reason==='writeFailed' && fresh()?.checkpoint===checkpoint ? 'refused' : 'stale';
        },
        async read() {
          if (activity==='uncertain') {
            if (!current()) throw Error('Save is not readable');
            setActivity('resting');
            render();
          }
          const next = fresh();
          if (next) reviewedCheckpoint = next.checkpoint;
          return next?.offer ?? null;
        },
      },returnFocus);
    },
  };
  const session: DungeonPresentationSession = {
    get snapshot() { return rendered; },
    get explorationStatus() {
      return activity==='preview' ? 'Feat picks are unavailable during the encounter preview.'
        : activity==='settling' || activity==='confirming' ? 'Saving the local Dungeon checkpoint…'
        : activity==='uncertain' ? 'Check the saved Dungeon before retrying.' : '';
    },
    lootStatus:'',
    ownsRanked:()=>false, // Only a canonically issued isolated local store can mount.
    dispatch:async()=>false,
  };
  function render() {
    // A queued continuation from this mount must not touch a replacement view.
    if (activity === 'closed') return false;
    const read = current();
    const input = read && source(read);
    const party = input && projectLocalDungeonFeatParty({ ...scope, revision:input.context.revision, checkpoint:input.checkpoint },input,catalog);
    if (!read || !party) {
      root.replaceChildren();
      return false;
    }
    rendered = { ...read.state.world, party };
    renderDungeon(root,rendered,session,dialogs,{inspectOnly:true},cache,map,tools,port);
    return true;
  }
  mountedStores.add(storage);
  const release = () => { ownMap?.dispose();mountedStores.delete(storage); };
  try {
    if (!render()) { release(); return null; }
  } catch (error) { release(); throw error; }
  return {
    refresh() {
      if (activity==='uncertain' && !dialogs.open && current()) setActivity('resting');
      return render();
    },
    beginEncounter(destinations: unknown) {
      if (activity!=='resting' || dialogs.open) return null;
      const read = current();
      const encounter = read && openLocalDungeonFeatTestEncounter(storage,scope,read.checkpoint,destinations,
        (requested, requestedSeed) => activity !== 'closed' && granted(requested, requestedSeed));
      if (!encounter) return null;
      setActivity('preview');
      render();
      let used = false;
      return { initial:encounter.initial, catalog:encounter.catalog, kind:encounter.kind,
        discard() {
          if (used || activity!=='preview') return;
          used = true;
          setActivity('resting');
          render();
        },
        async finish(commands: unknown) {
          if (used || activity!=='preview') return 'stale' as const;
          used = true;
          setActivity('settling');
          render();
          const outcome = await encounter.finish(commands);
          setActivity(outcome==='uncertain' ? 'uncertain' : 'resting');
          render();
          return outcome;
        },
      };
    },
    dispose() {
      if (activity==='closed') return;
      activity = 'closed';
      root.replaceChildren();
      try { if (dialogs.open) dialogs.close(); }
      finally { release(); }
    },
  };
}
