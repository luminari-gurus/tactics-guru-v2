import { consumeMageL10PartyMount } from '../persistence/localDungeonFeatEncounter';
import { CONE_OF_COLD_RULES, CONE_OF_COLD_CANDIDATE } from '../domain/coneOfCold';
import { DIMENSION_DOOR, DIMENSION_DOOR_CANDIDATE } from '../domain/dimensionDoor';
import { FAR_SHOT_CANDIDATE } from '../domain/farShot';
import { CURE_LIGHT_WOUNDS_CANDIDATE } from '../domain/cureLightWounds';
import { ICE_STORM_CANDIDATE } from '../domain/iceStorm';
import { SOLID_FOG_CANDIDATE } from '../domain/solidFog';
import { FIREBALL, FIREBALL_CANDIDATE } from '../domain/fireball';
import { HASTE, HASTE_CANDIDATE } from '../domain/haste';
import { BARKSKIN_CANDIDATE } from '../domain/barkskin';
import { SPIKE_GROWTH_CANDIDATE } from '../domain/spikeGrowth';
import { dungeonContent } from '../content/dungeon';
import { admitClassFeatCombatOption, inspectEarnedFighterL10TestParty, inspectEarnedMageL10TestParty, inspectEarnedRangerL10TestParty, projectLocalDungeonFeatParty } from '../domain/classFeatBattle';
import { commitClassFeatChoice } from '../domain/classFeatChoice';
import { classFeatLevel, CLASS_FEAT_XP_THRESHOLDS, nextClassFeatOffer } from '../domain/classFeatProgression';
import { IMPROVED_CRITICAL } from '../domain/improvedCritical';
import { SPRING_ATTACK_CANDIDATE } from '../domain/springAttackScope';
import { CLEAVE_CANDIDATE } from '../domain/cleave';
import { decodeClassFeatSave } from '../domain/classFeatSaveEnvelope';
import { DRIVING_BASH_CANDIDATE } from '../domain/drivingBash';
import { ENTANGLE_CANDIDATE } from '../domain/entangle';
import { MANYSHOT_CANDIDATE } from '../domain/manyshot';
import { POINT_BLANK_SHOT } from '../domain/pointBlankShot';
import { RAPID_SHOT_CANDIDATE } from '../domain/rapidShot';
import { FloorCache, type DungeonState } from '../domain/dungeon';
import { progressionLabel } from '../domain/progression';
import type { LocalDungeonFeatScope } from '../domain/localDungeonFeatEnvelope';
import { localDungeonFeatContext, localDungeonFeatTestChoiceAuthority, localDungeonFeatTestRevisions,
  type LocalFeatStorage, type LocalFeatTestGrant } from '../persistence/localDungeonFeatAuthority';
import { FALSE_LIFE_CANDIDATE } from '../domain/falseLife';
import { SCORCHING_RAY_CANDIDATE } from '../domain/scorchingRay';
import type { ContentCatalog } from '../content/types';
import type { EncounterKind } from '../content/encounterKinds';
import type { BattleState } from '../domain/types';
import { isLocalDungeonFeatTestDepth } from '../persistence/localDungeonFeatTestBounds';
import type { BattleDialogs } from '../ui/dialogs';
import { renderDungeon, type DungeonPresentationMap, type DungeonPresentationSession } from '../ui/dungeon';
import { DungeonMap } from '../ui/dungeonMap';
import { openFeatPicker } from '../ui/featPicker';
import type { FeatEntryPort, FeatEntryProjection } from '../ui/featPickerEntry';
import { TRIPPING_STRIKE_CANDIDATE } from '../domain/trippingStrike';
import { WEAPON_SPECIALIZATION } from '../domain/weaponSpecialization';
import type { FeatPickerCard, FeatPickerOffer } from '../ui/featPickerState';

const weaponSpecializationDetails = {
  effect:`Add +${WEAPON_SPECIALIZATION.damageBonus} damage to Fighter sword hits before critical and physical modifiers.`,
  targeting:'Basic Attack, Guarded Strike and learned Power Attack, including qualifying Cleave follow-ups if learned.',
  limits:'Does not change accuracy or apply to spells or control actions.',
};

const fighterL10Cards: Readonly<Record<string, Omit<FeatPickerCard, 'id' | 'label' | 'tier'>>> = Object.freeze({
  [IMPROVED_CRITICAL.id]:{
    effect:'Your sword critical range expands to natural 19–20.',
    kind:'Passive', timing:'On a sword attack.',
    targeting:'Basic Attack, Guarded Strike, and learned Power Attack, including qualifying follow-ups.',
    limits:'A natural 19 must still hit. No change to critical damage, spells, or shield attacks.',
  },
  [SPRING_ATTACK_CANDIDATE]:{
    effect:'Move in, make one basic sword attack, then retreat.',
    kind:'Active', timing:'Uses your action and movement, even on a miss.',
    targeting:'One adjacent enemy at the approach tile.',
    limits:'Once per encounter. Both legs use one shared movement budget.',
  },
});
const fighterL10Name=(id:string)=>id===IMPROVED_CRITICAL.id?'Improved Critical':'Spring Attack';

const rangerL10Cards: Readonly<Record<string, Omit<FeatPickerCard, 'id' | 'label' | 'tier'>>> = Object.freeze({
  [FAR_SHOT_CANDIDATE]:{
    effect:'Extend High Shot’s maximum range from five to six tiles.', kind:'Passive', timing:'Whenever you use High Shot.',
    targeting:'A hostile target in clear line of sight.', limits:'Does not extend other attacks or change accuracy or damage.',
  },
  [CURE_LIGHT_WOUNDS_CANDIDATE]:{
    effect:'Restore 1d8 + 5 HP, capped at the target’s maximum HP.', kind:'Active',
    timing:'One action, once per encounter. Keeps any unused move.',
    targeting:'Wounded self or a wounded living ally one tile away in clear line of sight.', limits:'Does not revive.',
  },
});
const rangerL10Name=(id:string)=>id===FAR_SHOT_CANDIDATE?'Far Shot':'Cure Light Wounds';
const mageL10Cards: Readonly<Record<string,Omit<FeatPickerCard,'id'|'label'|'tier'>>>=Object.freeze({
  [CONE_OF_COLD_CANDIDATE]: {
    kind:'Active', effect:'One shared 6d6 cold roll. Each target gets a Reflex save for half.',
    targeting:`Terrain-clipped cone in a cardinal direction; hits allies and enemies, not the caster. Reflex DC ${CONE_OF_COLD_RULES.dc}.`,
    timing:'One action; keeps unused movement.', limits:'Once per encounter. Does not leave ice behind.',
  },
  [DIMENSION_DOOR_CANDIDATE]: {
    kind:'Active', effect:'Teleport only the Mage; casting ends the turn.',
    targeting:`An empty walkable tile up to ${DIMENSION_DOOR.rangeMax} tiles away in line of sight.`,
    timing:'One action. A prior move is allowed, but no move or cast follows the teleport.', limits:'Once per encounter.',
  },
});
const mageL10Name=(id:string)=>id===CONE_OF_COLD_CANDIDATE?'Cone of Cold':'Dimension Door';


const previewCards: Readonly<Record<string, Omit<FeatPickerCard, 'id' | 'label' | 'tier'>>> = Object.freeze({
  'class-feat:fighter:second-wind': {
    effect:'Restore up to 4 + your power in missing HP.',
    kind:'Active', timing:'One action.', targeting:'Fighter only.', limits:'Once per battle; cannot revive.',
  },
  'class-feat:fighter:taunt': {
    effect:'An enemy must target the Fighter with hostile actions until its next turn ends.',
    kind:'Active', timing:'One action.', targeting:'One adjacent living enemy in line of sight.', limits:'No damage or movement block.',
  },
  'class-feat:fighter:power-attack': {
    effect:'Trade −2 accuracy for +2 melee damage on one strike.',
    kind:'Active', timing:'One action.', targeting:'One adjacent living enemy.', limits:'The penalty applies before the roll.',
  },
  'class-feat:fighter:total-defense': {
    effect:'Gain +4 dodge armor class until your next turn starts.',
    kind:'Active', timing:'One action.', targeting:'Fighter only.', limits:'Does not stack with Guarded Strike or prevent automatic hits.',
  },
  [CLEAVE_CANDIDATE]: {
    effect:'After you defeat an enemy with a melee strike, make the same strike against another reachable enemy.',
    kind:'Passive', timing:'Automatic after a qualifying defeat; no extra action.',
    targeting:'One reachable adjacent enemy chosen by the game.', limits:'Basic Attack, Guarded Strike or learned Power Attack only; no chain.',
  },
  [DRIVING_BASH_CANDIDATE]: {
    effect:'Both sides roll d20 + their own Power. If you beat your target, push it one tile directly away.',
    kind:'Active', timing:'One action for a legal attempt, even if resisted.',
    targeting:'One adjacent living enemy with a safe, empty landing tile.', limits:'Deals no damage. Ties resist.',
  },
  [WEAPON_SPECIALIZATION.id]: {
    ...weaponSpecializationDetails,
    kind:'Passive', timing:'Automatic; no action or extra roll.',
  },
  [TRIPPING_STRIKE_CANDIDATE]: {
    effect:'Win an opposed roll to knock the target Prone: −4 AC against melee until it spends its next move standing up.',
    kind:'Active', timing:'One action, once per battle. A legal attempt spends the use even if resisted.',
    targeting:'One adjacent living enemy in line of sight. Debuff-immune enemies cannot be tripped.',
    limits:'Your Power vs the better of its Power or Dexterity. Ties resist. No damage.',
  },
  'class-feat:ranger:mark-target': {
    effect:'The next player attack roll against this enemy gains +2 accuracy and consumes the mark, even on a miss.',
    kind:'Active', timing:'One action.', targeting:'One living enemy 2–5 tiles away in line of sight.', limits:'Does not affect automatic hits.',
  },
  'class-feat:ranger:pinning-shot': {
    effect:'Stop the enemy’s ordinary movement until its next turn ends.',
    kind:'Active', timing:'One action.', targeting:'One living enemy 2–5 tiles away in line of sight.', limits:'No damage; the enemy can still attack.',
  },
  [POINT_BLANK_SHOT.id]: {
    effect:'Gain +1 accuracy and +1 damage per arrow on approved bow shots 2–3 tiles away.',
    kind:'Passive', timing:'Automatic on qualifying bow attacks.', targeting:'Nearby living enemies.', limits:'Does not change minimum range or line of sight.',
  },
  [RAPID_SHOT_CANDIDATE]: {
    effect:'Fire two arrows with separate attack rolls at −2 accuracy each.',
    kind:'Active', timing:'Uses both movement and action; you cannot move first.',
    targeting:'One living enemy 2–5 tiles away in line of sight.', limits:'Stops if the first arrow defeats the target.',
  },
  [MANYSHOT_CANDIDATE]: {
    effect:'Fire two arrows with one attack roll at −4 accuracy. Only the first arrow can deal critical damage.',
    kind:'Active', timing:'One action; normal movement is still available.',
    targeting:'One living enemy 2–3 tiles away in line of sight.',
  },
  [ENTANGLE_CANDIDATE]: {
    effect:'Each affected creature rolls a Dexterity save (DC 12). Failure blocks movement; success halves it until that creature ends its turn.',
    kind:'Active', timing:'One action, once per battle.',
    targeting:'Visible vegetated ground 1–4 tiles away and its vegetated cardinal neighbors. Can affect allies and the caster.',
    limits:'Requires vegetation. Dry battlefields, including generated deserts without grass, may offer no legal cast.',
  },
  [BARKSKIN_CANDIDATE]: {
    effect:'Give +2 natural armor class for the rest of the battle.',
    kind:'Active', timing:'One action, once per battle. Keeps normal movement.',
    targeting:'The Ranger or one cardinal-adjacent living ally in line of sight.',
    limits:'Stacks with Shield and other armor bonuses, but it does not stop automatic hits such as Magic Missile.',
  },
  [SPIKE_GROWTH_CANDIDATE]: {
    effect:'Mark grass for two rounds. Each tile voluntarily entered deals 1d4 piercing damage; a failed Dexterity save (DC 12) halves the mover’s next move.',
    kind:'Active', timing:'One action, once per battle. Keeps normal movement.',
    targeting:'Visible grass 1–4 tiles away and its eligible cardinal neighbors. Allies, enemies and the caster can all be hurt.',
    limits:'Dry battlefields may offer no legal cast. Standing still or being pushed does not trigger the spikes.',
  },
  [ICE_STORM_CANDIDATE]: {
    effect:'Deal 3d6 bludgeoning plus 2d6 cold to all living creatures in the cross. No save. Entering the affected tiles costs double movement for one round; no repeat damage.',
    kind:'Active', timing:'One action, once per battle. Keeps normal movement.',
    targeting:'Visible ground 1–5 tiles away and its cardinal neighbors, clipped by walls and void.',
    limits:'Can harm allies and the caster. The terrain effect ends at the caster’s next initiative slot.',
  },
  [SOLID_FOG_CANDIDATE]: {
    effect:'A stationary cloud. Entering fog costs double movement and it blocks sight beyond adjacent tiles. Affects both sides and deals no damage.',
    kind:'Active', timing:'One action, once per battle. Keeps normal movement.',
    targeting:'Visible ground 1–5 tiles away and its cardinal neighbors, clipped by walls and void.',
    limits:'Expires at the caster’s initiative two rounds later. Adjacent targeting still follows ordinary terrain rules.',
  },
  [FIREBALL_CANDIDATE]: {
    effect:`Roll ${FIREBALL.damageDice}d${FIREBALL.damageDie} fire for all creatures in the blast. Each affected creature makes a Dexterity save (DC ${FIREBALL.dc}) for half damage.`,
    kind:'Active', timing:'One action, once per battle. Keeps normal movement.',
    targeting:`Visible ground ${FIREBALL.rangeMin}–${FIREBALL.rangeMax} tiles away; the blast spreads up to ${FIREBALL.radius} tiles, blocked by walls.`,
    limits:'Can harm allies and the caster. Review the affected tiles and creatures before confirming.',
  },
  [HASTE_CANDIDATE]: {
    effect:`Give +${HASTE.movementBonus} movement, +${HASTE.attackBonus} to attack rolls and +${HASTE.armorBonus} AC for the recipient’s next ${HASTE.turns} turns.`,
    kind:'Active', timing:'One action, once per battle. Keeps the Mage’s movement when cast.',
    targeting:`The Mage or one living ally up to ${HASTE.rangeMax} tiles away in line of sight.`,
    limits:'After a basic attack, give up unused movement for a second basic attack. No additional spells or specials.',
  },
  'class-feat:mage:frost-snare': {
    effect:'Stop the enemy’s ordinary movement until its next turn ends.',
    kind:'Active', timing:'One action.', targeting:'One living enemy 2–4 tiles away in line of sight.', limits:'No damage; the enemy can still attack.',
  },
  [SCORCHING_RAY_CANDIDATE]: {
    effect:'Deal 4d6 fire damage on a hit, doubled on a critical.',
    kind:'Active', timing:'One action, once per battle. A miss spends the cast.',
    targeting:'One living enemy 1–4 tiles away in line of sight. Rolls against normal armor class.',
  },
  [FALSE_LIFE_CANDIDATE]: {
    effect:'Gain 1d10 + Mage level temporary HP (level bonus capped at +10). Absorbs damage before normal HP.',
    kind:'Active', timing:'One action, once per battle.', targeting:'Mage only.',
    limits:'Temporary HP cannot be healed. It lasts until depleted or the battle ends.',
  },
  'class-feat:mage:shield': {
    effect:'Gain +4 shield armor class and block Magic Missile until the start of your second subsequent turn.',
    kind:'Active', timing:'One action.', targeting:'Mage only.', limits:'Once per battle; does not stack.',
  },
});
const { catalog } = dungeonContent;
export type LocalDungeonFeatPartyView = { root: HTMLElement; dialogs: BattleDialogs; tools: HTMLElement; map?: DungeonPresentationMap };
type Activity = 'resting' | 'preview' | 'settling' | 'confirming' | 'uncertain' | 'closed';
const mountedStores = new WeakSet<LocalFeatStorage>();

type FighterL10ChoiceWitness = {
  allows(checkpoint:string):boolean;
  saved(before:string,after:string):void;
};

type EncounterOutcome=Awaited<ReturnType<NonNullable<ReturnType<typeof localDungeonFeatTestRevisions>>['commit']>>;
type TestEncounterPreview={
  initial:BattleState;
  catalog:ContentCatalog;
  kind:EncounterKind;
  finish(commands:unknown):Promise<EncounterOutcome|'notAdmitted'|'invalidVictory'>;
};

/** Actual test Party view; the isolated encounter owner controls the host lifecycle. */
export function mountTestPartyView(view:LocalDungeonFeatPartyView,storage:LocalFeatStorage,expected:LocalDungeonFeatScope,
  granted?:LocalFeatTestGrant,fighterL10?:FighterL10ChoiceWitness,
  openPreview?:(checkpoint:string,destinations:unknown,grant:LocalFeatTestGrant)=>TestEncounterPreview|null, rangerL10Checkpoint?:string, mageL8Carry=false, mageL10Permit?:object) {
  if (import.meta.env.DEV !== true || !granted || mountedStores.has(storage)) return null;
  const scope = Object.freeze({ ...expected });
  const mageL10Checkpoint=mageL10Permit && consumeMageL10PartyMount(mageL10Permit,storage,scope);
  if (mageL10Permit && !mageL10Checkpoint) return null;
  const revisions = localDungeonFeatTestRevisions(storage, scope);
  const origin = revisions?.read();
  if (!revisions || !origin) return null;
  const writer = revisions, seed = origin.seed, { root, dialogs, tools } = view;
  const cache = new FloorCache();
  let activity: Activity = 'resting';
  let rendered: DungeonState;
  let learnedCleave = false, learnedPointBlank = false, learnedWeaponSpecialization = false;
  let learnedFighterL10:string|undefined, learnedRangerL10:string|undefined, selectedRangerCheckpoint:string|undefined;
  let learnedMageL10:string|undefined, selectedMageL10Checkpoint:string|undefined;
  let selectedMageL8:{before:string;after:string;candidateId:string}|undefined;
  const hasGrant = () => {
    try { return import.meta.env.DEV === true && granted(scope, seed) === true; }
    catch { return false; }
  };
  const current = () => {
    if (activity === 'closed' || !hasGrant()) return null;
    const read = writer.read();
    if (mageL10Checkpoint) {
      const mage=read?.state.party[2];
      return read && read.checkpoint===(selectedMageL10Checkpoint??mageL10Checkpoint) &&
        read.state.world.depth===8 && read.state.world.phase==='ready' &&
        mage?.heroId==='mage' && mage.hp>0 && mage.xp>=CLASS_FEAT_XP_THRESHOLDS[9] &&
        read.state.party.every(hero=>hero.xp<CLASS_FEAT_XP_THRESHOLDS[10]) ? read : null;
    }
    if (rangerL10Checkpoint) {
      const ranger=read?.state.party[1];
      return read && read.checkpoint===(selectedRangerCheckpoint??rangerL10Checkpoint) &&
        read.state.world.depth===8 && read.state.world.phase==='ready' &&
        ranger?.heroId==='ranger' && ranger.hp>0 && ranger.xp>=CLASS_FEAT_XP_THRESHOLDS[9] &&
        read.state.party.every(hero=>hero.xp<CLASS_FEAT_XP_THRESHOLDS[10]) ? read : null;
    }
    if (fighterL10) {
      const fighter=read?.state.party[0];
      return read && fighterL10.allows(read.checkpoint) && read.state.world.depth===8 && read.state.world.phase==='ready' &&
        fighter?.heroId==='fighter' && fighter.hp>0 && fighter.xp>=CLASS_FEAT_XP_THRESHOLDS[9] &&
        read.state.party.every(hero=>hero.xp<CLASS_FEAT_XP_THRESHOLDS[10]) ? read : null;
    }
    // Inspection does not grant encounter entry or an unsupported pick.
    // All three can inspect the L8 resting checkpoint. Only implemented
    // pairs may still offer a pick, and encounter admission is separate.
    return read && isLocalDungeonFeatTestDepth(read.state.world) &&
      read.state.party.every(hero=>hero.xp < CLASS_FEAT_XP_THRESHOLDS[8]) ? read : null;
  };
  const source = (read: NonNullable<ReturnType<typeof current>>) => ({
    checkpoint:read.checkpoint, context:localDungeonFeatContext(scope, read.state), phase:read.state.world.phase,
    hasActiveBattle:false, featText:read.state.featText, party:read.state.party,
  });
  const cards=mageL10Checkpoint?mageL10Cards:fighterL10?fighterL10Cards:rangerL10Checkpoint?rangerL10Cards:previewCards;
  const option: NonNullable<ReturnType<typeof localDungeonFeatTestChoiceAuthority>>['admitOption'] = (context,hero,id,text) => {
    if (!Object.hasOwn(cards,id) || (activity!=='resting' && activity!=='confirming') || !hasGrant()) return 'inactive';
    if (mageL10Checkpoint) {
      const read=current();
      if (hero!=='mage' || !read || context.revision!==read.revision || context.runId!==scope.runId ||
          context.mode!==scope.mode || context.policy!==scope.policy || text!==read.state.featText) return 'inactive';
      const projected=inspectEarnedMageL10TestParty({...scope,revision:read.revision,checkpoint:read.checkpoint},source(read),catalog);
      return projected && !projected.mageL10Pick ? 'admitted' : 'inactive';
    }
    if (rangerL10Checkpoint) {
      const read=current();
      if (hero!=='ranger' || !read || context.revision!==read.revision || context.runId!==scope.runId ||
          context.mode!==scope.mode || context.policy!==scope.policy || text!==read.state.featText) return 'inactive';
      const projected=inspectEarnedRangerL10TestParty({...scope,revision:read.revision,checkpoint:read.checkpoint},source(read),catalog);
      return projected && !projected.rangerL10Pick ? 'admitted' : 'inactive';
    }
    if (!fighterL10) return admitClassFeatCombatOption({...scope,revision:context.revision},context,catalog,hero,id,text,'dev-party-inspection');
    const read=current();
    if (hero!=='fighter' || !read || context.revision!==read.revision || context.runId!==scope.runId ||
        context.mode!==scope.mode || context.policy!==scope.policy || text!==read.state.featText) return 'inactive';
    const projected=inspectEarnedFighterL10TestParty({...scope,revision:read.revision,checkpoint:read.checkpoint},source(read),catalog);
    return projected && !projected.fighterL10Pick ? 'admitted' : 'inactive';
  };
  const authority = localDungeonFeatTestChoiceAuthority(storage, scope, {
    localOnly: () => (activity === 'resting' || activity === 'confirming') && current() !== null,
    option,
  });
  if (!authority) return null;
  const choices = authority;
  if (!current() || mountedStores.has(storage)) return null;
  const ownMap = view.map ? null : new DungeonMap(()=>{},()=>true,false);
  const map = view.map ?? ownMap!;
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
      if ((fighterL10 && ledger.heroId!=='fighter') || (rangerL10Checkpoint && ledger.heroId!=='ranger') || (mageL10Checkpoint && ledger.heroId!=='mage')) continue;
      const pick = nextClassFeatOffer(ledger);
      if (!pick) continue;
      const heroId = ledger.heroId;
      const admitted = pick.options.filter(({id})=>option(context,heroId,id,featText)==='admitted');
      // Require both new cards for the current tier. Older unchosen cards
      // may carry forward, but cannot make up for an incomplete new pair.
      if (admitted.filter(option=>option.tier===pick.earnedTier).length !== 2) continue;
      available.push({ mode, runId, revision, heroId, heroLabel:heroId[0].toUpperCase()+heroId.slice(1), tier:pick.earnedTier,
        remaining:Math.floor(classFeatLevel(ledger.xp)!/2)-ledger.picks.length,
        cards:admitted.map(({id,name,tier})=>({ id, label:name, tier, ...cards[id] })) });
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
          if (fighterL10 && result.ok) {
            const saved=writer.read();
            const projected=saved && inspectEarnedFighterL10TestParty({...scope,revision:saved.revision,checkpoint:saved.checkpoint},source(saved),catalog);
            if (saved?.revision===result.revision && projected?.fighterL10Pick===choice.candidateId)
              fighterL10.saved(checkpoint,saved.checkpoint);
          }
          if (rangerL10Checkpoint && result.ok && activity!=='closed') {
            const saved=writer.read();
            const projected=saved && inspectEarnedRangerL10TestParty({...scope,revision:saved.revision,checkpoint:saved.checkpoint},source(saved),catalog);
            if (saved?.revision===result.revision && projected?.rangerL10Pick===choice.candidateId)
              selectedRangerCheckpoint=saved.checkpoint;
          }
          if (mageL10Checkpoint && result.ok && activity!=='closed') {
            const saved=writer.read();
            const projected=saved && inspectEarnedMageL10TestParty({...scope,revision:saved.revision,checkpoint:saved.checkpoint},source(saved),catalog);
            if (saved?.revision===result.revision && projected?.mageL10Pick===choice.candidateId)
              selectedMageL10Checkpoint=saved.checkpoint;
          }
          if (mageL8Carry && result.ok && activity!=='closed' && choice.heroId==='mage' && choice.earnedTier===8 &&
              (choice.candidateId===ICE_STORM_CANDIDATE || choice.candidateId===SOLID_FOG_CANDIDATE)) {
            const saved=writer.read();
            if (saved?.revision===result.revision)
              selectedMageL8={before:checkpoint,after:saved.checkpoint,candidateId:choice.candidateId};
          }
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
    describeProgression:hero=>progressionLabel(hero,CLASS_FEAT_XP_THRESHOLDS)+
      (hero.heroId==='fighter' && learnedFighterL10 ? ' · Level 10 feat: '+fighterL10Name(learnedFighterL10) : '')+
      (hero.heroId==='ranger' && learnedRangerL10 ? ' · Level 10 feat: '+rangerL10Name(learnedRangerL10) : '')+
      (hero.heroId==='mage' && learnedMageL10 ? ' · Level 10 feat: '+mageL10Name(learnedMageL10) : ''),
    passiveFeats:heroId=>heroId==='fighter'
      ? [...(learnedCleave?['Cleave']:[]),...(learnedWeaponSpecialization?[
        `Weapon Specialization: ${weaponSpecializationDetails.effect} ${weaponSpecializationDetails.targeting} ${weaponSpecializationDetails.limits}`,
      ]:[])]
      : heroId==='ranger' && learnedPointBlank ? ['Point Blank Shot'] : [],
    ownsRanked:()=>false, // Only a canonically issued isolated local store can mount.
    dispatch:async()=>false,
  };
  function render() {
    // A queued continuation from this mount must not touch a replacement view.
    if (activity === 'closed') return false;
    const read = current();
    const input = read && source(read);
    const admission=input && {...scope,revision:input.context.revision,checkpoint:input.checkpoint};
    const l10Projection=fighterL10 && input && admission && inspectEarnedFighterL10TestParty(admission,input,catalog);
    const rangerProjection=rangerL10Checkpoint && input && admission ? inspectEarnedRangerL10TestParty(admission,input,catalog) : null;
    const mageProjection=mageL10Checkpoint && input && admission ? inspectEarnedMageL10TestParty(admission,input,catalog) : null;
    const projection=mageL10Checkpoint ? mageProjection : fighterL10 ? l10Projection : rangerL10Checkpoint ? rangerProjection : input && admission && projectLocalDungeonFeatParty(admission,input,catalog,'dev-party-inspection');
    if (!read || !projection) {
      root.replaceChildren();
      return false;
    }
    learnedFighterL10=l10Projection?.fighterL10Pick;
    learnedRangerL10=rangerProjection?.rangerL10Pick;
    learnedMageL10=mageProjection?.mageL10Pick;
    learnedCleave = projection.cleave;
    learnedWeaponSpecialization = projection.weaponSpecialization;
    learnedPointBlank = projection.pointBlank;
    rendered = { ...read.state.world, party:projection.party };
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
    mageL8Selection:()=>selectedMageL8,
    mageL10Selection:()=>selectedMageL10Checkpoint,
    rangerSelection:()=>selectedRangerCheckpoint,
    beginEncounter(destinations: unknown) {
      if (!openPreview || fighterL10 || rangerL10Checkpoint || mageL10Checkpoint || activity!=='resting' || dialogs.open) return null;
      const read = current();
      const encounter = read && openPreview(read.checkpoint,destinations,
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
