import { classGearCatalog } from '../content/items';
import { SITE_LABELS, TRAP_HARM } from '../domain/explorationSites';
import { freshDungeonTutorial, tutorialStorage } from './dungeonTutorial';
import { levelUpFeedback, progressionLabel, type ProgressHero } from '../domain/progression';
import { BattleSession } from './BattleSession';
import { MATERIAL_SHOP, tradeMaterial, type MaterialTrade, type TradeResult } from '../domain/materialTrade';
import { WORKSHOPS, type StarterRecipe } from '../content/recipes';
import { craftResult, payForCraft, pendingOrder } from '../domain/crafting';
import { atWorkshop, craftDungeon, atShop, currentFloor, DUNGEON_GEAR_RARITY, discoveredSites, stepDungeon, type DungeonFloor, type ExplorationCommand, type ExplorationMode, acceptDungeonBattle, dungeonBattle, dungeonBoundary, dungeonItemWith, dungeonItem, freshDungeon, freshLocalDungeon, withMaterials, freshRankedDungeon, readDungeon, startDungeonBattle, type DungeonState, type DungeonItemCommand, type FloorDescriptor } from '../domain/dungeon';
import { decodeDungeon, encodeDungeonWithState as encodeDungeon } from '../persistence/playableDungeonSave';
import { freshClassFeatLedger, CLASS_FEAT_XP_THRESHOLDS } from '../domain/classFeatProgression';
import { productionRoster } from '../domain/rankedProductionEncounter';
import { reduceProductionFeats } from '../domain/rankedProductionLedger';
import { playerFeatPins as pins, type RankedFeatDecision } from '../domain/rankedDungeonProductionFeats';
import { acceptProductionBattle, advanceProductionWorld, productionBattle, productionLedgers, stepProductionWorld } from '../domain/rankedProductionSave';
import { hashCanonical, hashJson } from '../domain/contentIdentity';
import { createDungeonStorage, hasSavedDungeonDefeat, sameDungeonSlot, removingDungeonSaveWouldReopenRun, resumableDungeonSave, resumableDungeonSlot, type DungeonInspection, type DungeonSlot, type PairedJournalGuard, type serializeBrowserDungeonWrite } from '../persistence/dungeonStorage';
import { dungeonRunRecord, type RunRecord } from '../domain/runRecords';
import type { RunHistory } from './RunHistory';
import { acceptBattleStats, boundedStat, dungeonProgressStats, freshRunStats, type AcceptedBattle } from '../domain/runStats';
import type { BattleState, ReplayCommand } from '../domain/types';
import { ActivePlaytime } from './ActivePlaytime';
import { isPlayableDungeonAdmission, type RankedDungeonAdmission, type RankedDungeonInput } from '../domain/rankedDungeonAdmission';
import { playableDungeonRuleset, rankedShopRuleset } from '../domain/rankedDungeonVersions';
import { digest as rankedDigest, type RankedDungeonCapture } from '../persistence/rankedDungeonCapture';
import { classifySaveIssue, reportDungeonFailure, syncDungeonTelemetryPhase } from '../telemetry/dungeon';
import type { Failure, SaveIssue } from '../telemetry/telemetry';
import { dungeonMaterialSourcesHere, settleDungeonMaterialPickup, type DungeonMaterialClaim } from '../domain/dungeon';
import { claimMaterialPickup, forgetDungeons, type MaterialAmount, type MaterialPickupResult } from '../domain/accountInventory';
import { MATERIAL_CATALOG } from '../content/craftingMaterials';
import type { AccountStorage } from '../persistence/accountStorage';
import { autoCollectDungeon, victoryAutoCollectIntent, type DungeonAutoCollectIntent } from '../domain/dungeonAutoCollect';
import { dungeonEncounterKey, trackDungeonContinued, trackDungeonEncounterResumed, trackDungeonEnded, trackDungeonProgress, trackDungeonStarted, type PickupMode } from './dungeonProgressTelemetry';

const playableStep: typeof stepDungeon = (state, command, mode) => {
  const party = productionLedgers(state);
  return party ? stepProductionWorld(state, party, command, pins) : stepDungeon(state, command, mode);
};

/** Victory loot and caches in one shape. */
const groundItems = (floor: DungeonFloor) => [...floor.loot ?? [], ...(floor.sites ?? []).flatMap(site =>
  site.kind === 'cache' ? [{ id: site.id, cell: site.cell, itemId: site.itemId, remaining: site.status === 'open' ? 1 : 0 }] : [])];
/** Name sites the party just found, scouted or finished on the floor it acted on. */
function siteFeedback(before: DungeonState, after: DungeonState) {
  const old = currentFloor(before), floor = after.floors[before.depth - 1];
  if (!floor.sites) return '';
  const known = new Set(discoveredSites(old).map(site => site.id));
  const found = discoveredSites(floor).filter(site => !known.has(site.id)).map(site => SITE_LABELS[site.status].toLowerCase());
  const trap = floor.sites.find((site, i) => site.kind === 'trap' && site.status !== old.sites![i].status);
  return [floor.scouted && !old.scouted && !found.length ? 'Nothing new to find on this floor.' : '',
    found.length ? `Found: ${found.join(', ')}.` : '',
    trap ? trap.status === 'disarmed' ? 'Trap disarmed.' : `The trap went off. ${TRAP_HARM}` : ''].filter(Boolean).join(' ');
}
/** Describe the accepted transfer, including pickups that accompany a stair step. */
function pickupFeedback(before: DungeonState, after: DungeonState, cell: number) {
  const oldLoot = groundItems(before.floors[before.depth - 1]);
  const newLoot = groundItems(after.floors[before.depth - 1]);
  const collected = oldLoot.filter(item => item.cell === cell && item.remaining > 0 &&
    newLoot.some(next => next.id === item.id && next.remaining === 0));
  const left = newLoot.filter(item => item.cell === cell && item.remaining > 0);
  const labels = new Map<string, number>();
  for (const item of collected) {
    const label = classGearCatalog[item.itemId].label;
    labels.set(label, (labels.get(label) ?? 0) + 1);
  }
  const acquired = labels.size ? `Picked up ${[...labels].map(([label, count]) => `${label}${count > 1 ? ` ×${count}` : ''}`).join(', ')}.` : '';
  const capacity = left.length ? `Inventory full: ${left.length} ${left.length === 1 ? 'item remains' : 'items remain'} on the ground.` : '';
  return [acquired, capacity].filter(Boolean).join(' ');
}
function materialList(amounts: readonly MaterialAmount[]) {
  const totals = new Map<string, number>();
  for (const { materialId, quantity } of amounts) {
    const label = MATERIAL_CATALOG[materialId]?.label ?? materialId;
    totals.set(label, (totals.get(label) ?? 0) + quantity);
  }
  return [...totals].map(([label, quantity]) => `${label} ×${quantity}`).join(', ');
}
/** Crafting materials go to the account; units over a full stack stay on the ground. */
export function materialPickupFeedback(accepted: readonly MaterialAmount[], refused: readonly MaterialAmount[]) {
  return [accepted.length ? `Gathered ${materialList(accepted)}.` : '',
    refused.length ? `Material stack full: ${materialList(refused)} ${refused.length === 1 && refused[0].quantity === 1 ? 'remains' : 'remain'} on the ground.` : '']
    .filter(Boolean).join(' ');
}
/** A battle the dungeon admitted could not be constructed; already reported as `encounter_start`. */
export class EncounterStartError extends Error {
  constructor(cause: unknown) { super('Encounter could not start', { cause }); this.name = 'EncounterStartError'; }
}
/** One bounded classification per inspection: a damaged slot outranks an unreadable one. */
export function inspectionIssue(review: DungeonInspection): SaveIssue | null {
  const slots = [review.primary, review.backup];
  const invalid = slots.find(slot => slot.status === 'invalid');
  if (invalid) return invalid.reason === 'incompatible' ? 'incompatible' : 'recovery_required';
  return slots.some(slot => slot.status === 'unavailable') ? 'unavailable' : null;
}
type CraftResponse = { ok: true; recipe: StarterRecipe; recovered: boolean; result: ReturnType<typeof craftResult> }
  | { ok: false; reason: string };

export class DungeonSession {
  /** Keep a practice session's movement, storage and absence of record writers together. */
  static tutorial(id: string, serializeWrite?: typeof serializeBrowserDungeonWrite, access?: Parameters<typeof tutorialStorage>[0]) {
    const session = new DungeonSession(freshDungeonTutorial(id), tutorialStorage(access), null, undefined, serializeWrite);
    session.mode = 'tutorial';
    return session;
  }
  private mode: ExplorationMode = 'standard';
  get tutorialComplete() { return this.mode === 'tutorial' && this.current.depth > 1; }
  private current: DungeonState;
  private battle: BattleSession | null = null;
  private disposed = false;
  private ended = false;
  private pendingEndEvent: { id: string; ranked: boolean } | null = null;
  private review: DungeonInspection | null = null;
  /** Telemetry: the encounter this document entered or already reported as resumed. */
  private openedEncounter: string | null = null;
  private unsaved = false;
  private progressSaved = false;
  private savedActiveMs = 0;
  private savedRevision: number | null = null;
  private boundaryError = '';
  private expectedPrimary: string | null | undefined;
  private expectedBackup?: DungeonInspection['backup'];
  private retained: { label: string; text: string }[] = [];
  private started = false;
  private readonly playtime: ActivePlaytime | null;
  /** The latest autosave waiting for exclusive access, if its lineage is still current. */
  private queuedSave: { snapshot: DungeonState; quiet: boolean } | null = null;
  readonly history: RunHistory | null;
  private message = 'Progress has not been saved';
  private lootMessage = '';
  get lootStatus() { return this.lootMessage; }
  private victoryNotice = '';
  get explorationStatus() { return this.withHistory([this.victoryNotice, this.message].filter(Boolean).join(' ')); }
  get status() {
    const message = this.lootMessage && this.message
      ? `${this.message.replace(/\.$/, '')}. ${this.lootMessage}` : this.message || this.lootMessage;
    return this.withHistory(message);
  }
  private withHistory(message: string) {
    return [this.boundaryError, message, this.ranked?.status, this.history?.status].filter(Boolean).join('. ');
  }
  onChange: (() => void) | null = null;
  private materialAccount: (() => AccountStorage | null) | null = null;
  /** Where collected crafting materials go. `resolve` must return the same storage while the player stays signed out,
   * and null otherwise. Without it, new dungeons hold no materials. */
  setMaterialAccount(resolve: (() => AccountStorage | null) | null) { this.materialAccount = resolve; }
  /** Bind a quote to this visit and provider. Only the account changes, so there
   * is no second save to reconcile after a crash, reload or run ending. */
  refreshRankedStash() { return this.ranked?.loadIssuedGear(this.current); }
  get rankedStash() { return this.ranked?.profileStash(this.current)?.gear; }
  get hasRankedShop() { return this.ranked?.hasShop === true && this.savesProgress && this.mode !== 'tutorial'; }
  private localVisit(eligible: (state: DungeonState) => boolean) {
    const storage = this.storage, serialize = this.serializeWrite, provider = this.materialAccount;
    if (!storage || !serialize || this.current.profileStash || this.ranked?.isActive || this.mode === 'tutorial' || !eligible(this.current)) return null;
    const account = provider?.(), visit = this.spatialBoundary;
    if (!account || account.source === 'profile') return null;
    const present = () => !this.disposed && this.started && this.savesProgress && !this.ranked?.isActive &&
      this.current.id === visit.id && this.current.depth === visit.depth && this.current.revision === visit.revision &&
      eligible(this.current) && this.materialAccount === provider && provider?.() === account;
    return present() ? { storage, serialize, account, visit, present } : null;
  }

  private profileVisit(state: DungeonState) {
    const storage = this.storage, primary = this.expectedPrimary;
    if (!storage || !this.hasRankedShop || typeof primary !== 'string') return null;
    // A timer may queue its clock save behind this visit. The ranked digest
    // ignores only activeMs, so the next gameplay write can carry that time.
    const clockOnly = () => this.queuedSave?.snapshot === this.current && this.savedRevision === state.revision &&
      rankedDigest(this.current) === rankedDigest(state);
    return this.ranked!.shopVisit(state, () => !this.disposed && this.started && (!this.hasUnsavedProgress || clockOnly()) &&
      this.current.id === state.id && this.current.revision === state.revision &&
      this.current.depth === state.depth && !this.expectedBackup && this.expectedPrimary === primary && storage.matchesRankedPrimary(primary));
  }

  workshop() {
    if (this.current.profileStash) {
      const state = this.current;
      const visit = atWorkshop(state) && this.profileVisit(state);
      return visit ? { load: visit.load, craft: (id: StarterRecipe) => this.profileCraft(state, id) } : null;
    }
    const local = this.localVisit(atWorkshop);
    if (!local) return null;
    return {
      load: async () => {
        const loaded = await local.account.load();
        return loaded.ok && local.present() ? loaded.inventory : null;
      },
      craft: (id: StarterRecipe) => this.settleCraft(local, id),
    };
  }

  private profileCraft(source: DungeonState, requested?: StarterRecipe) {
    const serialize = this.serializeWrite;
    if (!serialize || !this.hasRankedShop || !source.workshops || source.phase !== 'ready') return Promise.resolve(null);
    const pending = new Promise<CraftResponse | null>(resolve => {
      const uncertain = () => resolve({ ok: false, reason: 'uncertain' });
      serialize(async () => {
        try {
          const visit = this.profileVisit(source);
          if (!visit) return uncertain();
          const order = await visit.craft(source, requested);
          if (!order) return resolve(requested ? { ok: false, reason: 'changed' } : null);
          if (!this.profileVisit(source)) return uncertain();
          // Playtime can advance while waiting for the profile. Keep the local
          // clock and the server's action order, just as for a ranked pickup.
          const next = { ...order.state, stats: this.current.stats };
          if (!this.write(next).ok) return uncertain();
          resolve(this.publishCraft(source, { ...order, state: next }));
        } catch { uncertain(); }
      }, uncertain);
    });
    this.pendingWrite = pending;
    return pending;
  }

  private publishCraft(source: DungeonState, order: { state: DungeonState; recipe: StarterRecipe; recovered: boolean }): CraftResponse {
    this.current = order.state;
    this.progressSaved = true;
    this.review = null;
    this.report(order.recovered ? 'Paid workshop item recovered.' : 'Workshop item saved.');
    return { ok: true, recipe: order.recipe, recovered: order.recovered,
      result: craftResult(source.seed, order.recipe, source.crafts?.length ?? 0) };
  }

  recoverCraft() {
    if (this.current.profileStash) return this.profileCraft(this.current);
    const local = this.localVisit(state => state.workshops === WORKSHOPS && state.phase === 'ready');
    return local ? this.settleCraft(local) : Promise.resolve(null);
  }

  /** Serialize the dungeon first, then debit under the account lock. A paid
   * order always takes priority, including after a lost write acknowledgement. */
  private settleCraft(local: NonNullable<ReturnType<DungeonSession['localVisit']>>, requested?: StarterRecipe) {
    const { storage, serialize, account, visit, present } = local;
    const refused = (reason: string): CraftResponse => ({ ok: false, reason });
    const pending = new Promise<CraftResponse | null>(resolve => {
      serialize(async () => {
        try {
          const source = this.current, primary = this.expectedPrimary, reviewed = storage.inspect();
          const backup = this.expectedBackup;
          const selected = backup ? reviewed.backup : reviewed.primary;
          const current = () => {
            if (!present() || this.current !== source || this.expectedPrimary !== primary || this.expectedBackup !== backup || this.hasUnsavedProgress ||
                storage.accountStatus(visit.id) !== 'open') return false;
            const now = storage.inspect();
            return sameDungeonSlot(now.primary, reviewed.primary) && sameDungeonSlot(now.backup, reviewed.backup);
          };
          // Only the selected checkpoint can receive a paid item. Never auto-replace a valid primary.
          if (!present() || this.hasUnsavedProgress || reviewed.primary.text !== primary ||
              (backup ? !sameDungeonSlot(selected, backup) || reviewed.primary.status === 'valid' : inspectionIssue(reviewed)) ||
              selected.status !== 'valid' || hashJson(selected.state) !== hashJson(source)) return resolve(refused('changed'));
          let reason = 'changed';
          let order: { state: DungeonState; recipe: StarterRecipe; recovered: boolean } | undefined;
          const write = await account.mutate(inventory => {
            if (!current()) return inventory;
            const paid = pendingOrder(source, inventory);
            if (paid === 'conflict' || (!paid && reviewed.primary.status === 'invalid')) return inventory;
            const recipe = paid ?? requested;
            if (!recipe) { reason = 'none'; return inventory; }
            const next = craftDungeon(source, recipe, !!paid);
            if (!next.ok) { reason = next.reason; return inventory; }
            if (!encodeDungeon(next.state).ok) { reason = 'save'; return inventory; }
            const charged = paid ? inventory : payForCraft(source, inventory, recipe);
            if (!charged) { reason = 'insufficient'; return inventory; }
            order = { state: next.state, recipe, recovered: !!paid };
            return charged;
          });
          if (!write.ok) return resolve(refused(write.reason));
          if (!order) {
            if (!requested && reason === 'capacity' && current()) this.report('Paid workshop delivery pending. Free space in your pack and reopen the workshop.');
            return resolve(reason === 'none' ? null : refused(reason));
          }
          if (!current()) return resolve(refused('pending'));
          if (reviewed.primary.status === 'invalid') {
            // Restore the paid item in memory. Only explicit recovery may remove damaged bytes.
            this.current = order.state;
            this.progressSaved = false;
            this.review = null;
            this.report('Paid workshop item recovered. Progress unsaved. Open Save recovery to export or repair the damaged save.');
            return resolve(refused('pending'));
          }
          if (!this.write(order.state).ok) {
            // Clear uncertainty before playtime resumes only if the old primary survived
            // and the backup is unchanged or was rotated to that exact primary.
            const after = storage.inspect();
            const retry = sameDungeonSlot(after.primary, reviewed.primary) &&
              (sameDungeonSlot(after.backup, reviewed.backup) || sameDungeonSlot(after.backup, reviewed.primary)) &&
              storage.acknowledge(after);
            this.report(retry ? 'Paid workshop delivery pending. Continue or reopen the workshop to retry.'
              : 'Workshop delivery unconfirmed. Continue the saved dungeon before placing another order.');
            return resolve(refused('pending'));
          }
          resolve(this.publishCraft(source, order));
        } catch { resolve(refused('uncertain')); }
      }, () => resolve(refused('busy')));
    });
    this.pendingWrite = pending;
    return pending;
  }

  materialShop() {
    if (this.hasRankedShop && atShop(this.current)) return this.profileVisit(this.current);
    const local = this.localVisit(state => state.shops === MATERIAL_SHOP && atShop(state));
    if (!local) return null;
    const { serialize, account, visit, present, storage: disk } = local;
    const changed = { ok: false, reason: 'changed' } as const;
    const uncertain = { ok: false, reason: 'uncertain' } as const;
    const exchange = (quote: MaterialTrade) => {
      // Follow the same lock order as pickups. Recheck ownership after waiting for each lock.
      const pending = new Promise<TradeResult | typeof uncertain>(resolve => {
        serialize(async () => {
          try {
            const primary = this.expectedPrimary, reviewed = disk.inspect();
            if (!present() || this.hasUnsavedProgress || this.expectedBackup !== undefined ||
                inspectionIssue(reviewed) || reviewed.primary.status !== 'valid' || reviewed.primary.text !== primary ||
                hashJson(reviewed.primary.state) !== hashJson(this.current)) return resolve(changed);
            let result: TradeResult = changed;
            const write = await account.mutate(inventory => {
              const now = disk.inspect();
              if (!present() || disk.accountStatus(visit.id) !== 'open' || this.expectedPrimary !== primary ||
                  !sameDungeonSlot(now.primary, reviewed.primary) || !sameDungeonSlot(now.backup, reviewed.backup)) return inventory;
              result = tradeMaterial(inventory, quote);
              return result.ok ? result.inventory : inventory;
            });
            resolve(write.ok ? result : write.reason === 'changed' ? changed : uncertain);
          } catch { resolve(uncertain); }
        }, () => resolve(changed));
      });
      this.pendingWrite = pending;
      return pending;
    };
    return { load: async () => {
      const loaded = await account.load();
      return loaded.ok && present() ? loaded.inventory : null;
    }, exchange };
  }
  private materialClaim: Promise<boolean> | null = null;
  onVictory: ((intent: DungeonAutoCollectIntent) => void) | null = null;
  completedBattle: unknown = null;
  constructor(initial: unknown, readonly storage: ReturnType<typeof createDungeonStorage> | null = createDungeonStorage(), history: RunHistory | null = null,
    now: () => number = () => performance.now(),
    private readonly serializeWrite?: typeof serializeBrowserDungeonWrite,
    private readonly ranked?: RankedDungeonCapture) {
    const checked = readDungeon(initial); if (!checked.ok) throw Error('Invalid dungeon'); this.current = checked.state;
    this.playtime = storage ? new ActivePlaytime(now) : null;
    if (!storage) { const { stats: _, ...untracked } = this.current; this.current = untracked; }
    this.history = storage ? history : null;
    if (this.history) this.history.onChange = () => { if (!this.disposed) this.report(this.message, this.lootMessage); };
    if (!storage) this.message = 'Testing dungeon. Progress resets on reload.';
    syncDungeonTelemetryPhase(this.current.phase);
  }
  private attachSavedDungeon(backup = false) {
    // Retry can adopt different bytes. Only a verified clock write may move
    // this review forward without a fresh Continue or choice confirmation.
    const storage = this.storage;
    let primary = this.expectedPrimary;
    this.ranked?.attach(this.current, backup, true, {
      matches: access => typeof primary === 'string' && !!storage?.matchesRankedPrimary(primary, access),
      clockSaved: () => { primary = storage?.lastSavedText(); },
    });
  }
  get hasRankedFeats() { return productionLedgers(this.current) !== null; }
  describeProgression(hero: ProgressHero) {
    return progressionLabel(hero, this.hasRankedFeats ? CLASS_FEAT_XP_THRESHOLDS : undefined);
  }
  get rankedFeatParty() {
    if (this.disposed || !this.started || !this.savesProgress || this.hasUnsavedProgress || this.expectedBackup ||
        this.phase !== 'ready' || !this.ranked?.canChooseFeat(this.current) ||
        !this.storage?.matchesRankedPrimary(this.expectedPrimary)) return null;
    return productionLedgers(this.current);
  }
  chooseRankedFeat(id: string, revision: number, decision: RankedFeatDecision) {
    return this.mutate(() => {
      const party = this.rankedFeatParty;
      if (!party || id !== this.current.id || revision !== this.current.revision) return 'stale';
      const next = reduceProductionFeats(party, decision);
      const roster = next && productionRoster(this.current, next, pins);
      if (!roster) return 'stale';
      // Replay decisions update the roster without moving the spatial cursor.
      const state = { ...this.current, party: roster };
      this.ranked!.record(decision);
      if (!this.write(state).ok) { this.ranked!.rewindPending(); return 'uncertain'; }
      this.current = state;
      this.review = null;
      this.report('Dungeon saved on this device');
      return 'saved';
    }, 'refused' as const);
  }
  get issuedFeatPolicy() {
    if (this.disposed || !this.started || !this.savesProgress || this.hasUnsavedProgress || this.expectedBackup ||
        !this.storage?.matchesRankedPrimary(this.expectedPrimary)) return null;
    return this.ranked?.issuedFeatPolicy(this.current) ?? null;
  }
  get issuedCandidates() {
    return this.issuedFeatPolicy ? this.ranked?.issuedCandidates(this.current) ?? [] : [];
  }
  get issuedFighterOffer() {
    return this.issuedFeatPolicy ? this.ranked?.issuedFighterOffer(this.current) ?? null : null;
  }
  get issuedRangerOffer() {
    return this.ranked?.issuedRangerOffer(this.current) ?? null;
  }
  get issuedMageOffer() {
    return this.ranked?.issuedMageOffer(this.current) ?? null;
  }
  get issuedFeatReview() {
    return this.issuedFeatPolicy ? this.ranked?.reviewIssuedFeat(this.current) ?? null : null;
  }
  confirmIssuedFeat(runId: string, revision: number, candidateId: string) {
    return this.mutate<'saved' | 'stale' | 'uncertain' | 'refused'>(() => {
      if (!this.serializeWrite || !this.ranked || this.current.id !== runId || this.current.revision !== revision ||
          !this.issuedFeatPolicy || this.issuedCandidates.includes(candidateId) ||
          !(this.issuedFighterOffer || this.issuedRangerOffer || this.issuedMageOffer)) return 'stale';
      return this.commitIssued(this.ranked.stageIssuedFeat(this.current, candidateId), candidateId);
    }, 'refused');
  }
  saveIssuedEncounter(checkpoint: { id: string; revision: number }, resolved: DungeonState, inputs: readonly RankedDungeonInput[]) {
    return this.mutate<'saved' | 'stale' | 'uncertain' | 'refused'>(() => {
      const pick = this.issuedFeatReview?.pick;
      if (!pick || !this.serializeWrite || !this.ranked || checkpoint.id !== this.current.id ||
          checkpoint.revision !== this.current.revision) return 'stale';
      return this.commitIssued(this.ranked.stageIssuedEncounter(this.current, resolved, inputs), pick.candidateId);
    }, 'refused');
  }
  private commitIssued(stage: ReturnType<RankedDungeonCapture['stageIssuedFeat']>, candidateId: string) {
    if (!stage) return 'refused';
    const { next } = stage;
    if (!this.write(next, stage.guard).ok) {
      if (this.storage?.matchesRankedPrimary(this.expectedPrimary)) stage.rollback(this.expectedPrimary);
      return 'uncertain';
    }
    const committed = next.phase !== 'defeat' || stage.commitDefeat(this.expectedPrimary);
    this.current = next;
    this.attachSavedDungeon();
    this.report('Dungeon saved on this device');
    if (next.phase === 'defeat') return committed ? 'saved' : 'uncertain';
    return this.ranked?.reviewIssuedFeat(this.current)?.pick?.candidateId === candidateId ? 'saved' : 'uncertain';
  }
  get snapshot() { return structuredClone(this.current); }
  /** Commands need only copied scalar identity; keep the full state private. */
  get spatialBoundary() { const {id,depth,revision}=this.current; return {id,depth,revision}; }
  get phase() { return this.current.phase; }
  /** Durable progress is independent of transient command/recovery feedback. */
  get hasUnsavedProgress() { return !this.ended && this.storage !== null && (this.unsaved || !this.progressSaved); }
  /** Saving mode stays enabled while ordinary writes are pending or need recovery. */
  get savesProgress() { return !this.ended && this.storage !== null && !this.unsaved; }
  private write(state: DungeonState, pairedJournal?: PairedJournalGuard) {
    if (!this.storage) throw Error('Testing dungeons have no save storage');
    const storage = this.storage;
    if (storage.ended(state.id)) return { ok: false as const, reason: 'this dungeon has ended' };
    let result: ReturnType<typeof storage.save> = { ok: false, reason: 'ranked replay could not be saved' };
    const clock = !pairedJournal && !this.expectedBackup && state.revision === this.savedRevision &&
      (state.stats?.activeMs ?? 0) > this.savedActiveMs ? this.ranked?.prepareIssuedClock(state, this.expectedPrimary) : undefined;
    const write = () => (result = storage.save(state, this.expectedPrimary, this.expectedBackup, pairedJournal ?? clock?.guard)).ok;
    if (this.ranked) this.ranked.save(state, write, () => storage.matchesRankedPrimary(this.expectedPrimary));
    else write();
    if (result.ok) {
      this.expectedPrimary = this.storage.lastSavedText();
      clock?.commit?.();
      this.expectedBackup = undefined;
      this.savedRevision = state.revision; this.savedActiveMs = state.stats?.activeMs ?? 0;
      this.storage.clearClockCheckpoint();
    } else reportDungeonFailure('save_write', this.current.phase, classifySaveIssue(result.reason));
    return result;
  }
  private get battleLive() { return !!this.battle && !['ended', 'disposed'].includes(this.battle.phase); }
  /** Restore the dungeon phase in shared telemetry context unless a live battle owns it. */
  syncTelemetryPhase() { syncDungeonTelemetryPhase(this.current.phase, this.battleLive); }
  private report(text: string, loot = '') {
    this.syncTelemetryPhase();
    this.message = text;
    this.lootMessage = loot;
    try { this.onChange?.(); } catch { /* Observers cannot undo state. */ }
  }
  dispose() {
    if (this.disposed) return;
    void this.flushPlaytime();
    this.disposed = true; this.battle?.dispose(); this.battle = null;
    this.onChange = null; this.onVictory = null;
    if (this.history) this.history.onChange = null;
  }
  private capturePlaytime(active?: boolean) {
    if (this.ended || !this.started || !this.playtime) return false;
    const elapsed = this.playtime.sample(active);
    if (!elapsed) return false;
    const before = this.current, stats = before.stats ?? freshRunStats('since-upgrade');
    this.current = { ...before, stats: { ...stats, activeMs: boundedStat(stats.activeMs + elapsed) } };
    this.progressSaved = false;
    // Only a clock update can advance a queued autosave's snapshot.
    if (this.queuedSave?.snapshot === before) this.queuedSave.snapshot = this.current;
    return true;
  }
  private checkpointPlaytime(active: boolean) {
    if (this.capturePlaytime(active) && this.queuedSave?.snapshot !== this.current) void this.save(true);
    // A background tab can close without another pagehide after this sample.
    const activeMs = this.current.stats?.activeMs ?? 0;
    if (this.started && this.savesProgress && this.expectedPrimary !== undefined && activeMs > this.savedActiveMs)
      this.storage?.clockCheckpoint(this.current.id, this.expectedPrimary, this.expectedBackup, activeMs);
  }
  setPlaytimeActive(active: boolean) {
    if (this.disposed) return;
    this.checkpointPlaytime(active && (this.current.phase === 'ready' || this.current.phase === 'battle' && !this.boundaryError && this.battle?.state.outcome === 'ongoing'));
  }
  async flushPlaytime() {
    if (this.disposed) return;
    this.checkpointPlaytime(false);
    let pending: Promise<unknown>;
    do { pending = this.pendingWrite; await pending; } while (this.pendingWrite !== pending);
  }
  private pendingWrite: Promise<unknown> = Promise.resolve();
  private mutate<T>(task: () => T | Promise<T>, failure: T, writes = true, {
    finishAfterDispose = false, reportUnavailable = (message: string) => this.report(message),
    failureCode = 'save_write' as Failure, waitForPrimary = true,
  } = {}): Promise<T> {
    const pending = new Promise<T>((resolve, reject) => {
      const unavailable = (contended = false) => {
        reportDungeonFailure(failureCode, this.current.phase, 'exclusive_access');
        reportUnavailable(contended
          ? 'Progress unsaved: another tab is saving. Open Save recovery to review the latest progress.'
          : 'Progress unsaved: exclusive save access unavailable. Open Save recovery to retry or export.');
        resolve(failure);
      };
      const run = async () => {
        if (this.disposed && !finishAfterDispose) { resolve(failure); return; }
        // A throwing task is a defect, not lock unavailability: settle here so the
        // serializer never misreports it, and let the caller see an encounter failure.
        try {
          const result = task();
          resolve(result instanceof Promise ? await result : result);
        } catch (error) {
          if (error instanceof EncounterStartError) { reject(error); return; }
          this.report('Progress may be unsaved: an unexpected error occurred. Open Save recovery to review or export.');
          resolve(failure);
          queueMicrotask(() => { throw error; });
        }
      };
      if (writes && this.storage && this.serializeWrite) this.serializeWrite(run, unavailable, { waitForPrimary }); else run();
    });
    this.pendingWrite = pending.catch(() => undefined); return pending;
  }
  private recordEnding() {
    if (!this.disposed && !this.ended && !this.storage?.ended(this.current.id) && this.history)
      void this.history.record(dungeonRunRecord(this.current, this.history.now()));
  }
  save(quiet = false) {
    if (this.ended) return Promise.resolve(false);
    // A newer save of the same lineage settles its pending predecessor's status.
    const request = { snapshot: this.current, quiet: quiet && (this.queuedSave?.quiet ?? true) };
    this.queuedSave = request;
    this.recordEnding();
    this.progressSaved = false;
    if (!request.quiet) this.report('Saving dungeon…');
    const settle = () => {
      if (this.queuedSave !== request) return false;
      this.queuedSave = null;
      return this.current === request.snapshot;
    };
    // Accepted progress stays durable after disposal; the storage compare-and-swap guards the write.
    return this.mutate(() => settle() && this.saveNow({ quiet: request.quiet || this.disposed }), false, !this.unsaved, {
      finishAfterDispose: true,
      reportUnavailable: message => { if (settle()) this.report(message); },
    });
  }
  private saveNow({ quiet = false, retryUnsaved = false } = {}) {
    if (this.disposed && !quiet) return false;
    // Accepted endings survive an independent active-save opt-out or conflict.
    if (!this.storage) { this.report('Testing dungeon. Progress resets on reload.'); return false; }
    if (this.unsaved && !retryUnsaved) { this.report('Playing unsaved. Floor travel requires saving; open Save recovery.'); return false; }
    const wasRanked = this.ranked?.isActive;
    const result = this.write(this.current);
    this.progressSaved = result.ok;
    if (result.ok) this.unsaved = false;
    if (!quiet || !result.ok || wasRanked !== this.ranked?.isActive || this.message.startsWith('Progress unsaved'))
      this.report(result.ok ? 'Dungeon saved on this device' : `Progress unsaved: ${result.reason}. Open Save recovery to retry or export.`);
    return result.ok;
  }
  ownsRanked(state: DungeonState) { return this.ranked?.owns(state) ?? false; }
  /** End the journey, unlike abandoning only its ranked eligibility. */
  endRun({ signal, checkOnly = false }: { signal?: AbortSignal; checkOnly?: boolean } = {}) {
    const id = this.current.id;
    // Startup can opt into play with no storage or writer lock. A save recovery
    // attempt sets an expected boundary, so it must still use the durable path.
    const localOnly = this.unsaved && this.expectedPrimary === undefined;
    return this.mutate<'ended' | 'refused' | 'uncertain'>(async () => {
      if (signal?.aborted || this.ended || this.disposed || !this.started || this.current.id !== id || this.current.phase === 'defeat') return 'refused';
      const storage = localOnly ? null : this.storage;
      const ranked = localOnly ? undefined : this.ranked;
      const receipt = storage?.endReceiptStatus(id);
      if (receipt === 'unavailable') {
        reportDungeonFailure('save_write', this.current.phase, 'unavailable');
        return 'uncertain';
      }
      let record: RunRecord | null = null;
      let retireRanked = false;
      let ending = this.pendingEndEvent?.id === id ? this.pendingEndEvent : null;
      if (receipt !== 'ended') {
        this.pendingEndEvent = null;
        if (checkOnly) {
          this.report('No End Run receipt was found. Review saved progress or retry.');
          return 'refused';
        }
        // Check the account under the dungeon writer lock, in the same order as payment.
        // The end receipt closes the run and only delivered gear can reach the stash.
        const source = this.current;
        if (!localOnly && source.workshops && !source.profileStash) {
          const store = this.materialAccount?.();
          if (!store || store.source === 'profile') {
            this.report('End Run needs the local workshop ledger. Return signed out on this device and continue the dungeon to check for paid items.');
            return 'refused';
          }
          const loaded = await store.load().catch(() => null);
          if (this.disposed || signal?.aborted || this.current !== source) return 'refused';
          if (!loaded?.ok || this.materialAccount?.() !== store || pendingOrder(source, loaded.inventory)) {
            this.report('Check for a paid workshop item before ending this run. Continue the dungeon or reopen the workshop.');
            return 'refused';
          }
        }
        if (ranked && !ranked.canEnd(this.current)) {
          this.report('End Run refused: the ranked attempt already finished or could not be checked. Review saved progress.');
          return 'refused';
        }
        record = this.history ? dungeonRunRecord(this.current, this.history.now(), true) : null;
        retireRanked = ranked?.owns(this.current) ?? false;
        ending = { id, ranked: retireRanked };
        const result = storage?.end(this.current, this.expectedPrimary, this.expectedBackup, record);
        if (result?.status === 'uncertain') {
          // Only the writer can report the ending. A stale tab may observe the same receipt.
          if (result.writeCompleted) this.pendingEndEvent = ending;
          reportDungeonFailure('save_write', this.current.phase, 'uncertain');
          return 'uncertain';
        }
        if (result?.status === 'refused') {
          reportDungeonFailure('save_write', this.current.phase, classifySaveIssue(result.reason));
          this.report(`End Run refused: ${result.reason}. Review saved progress before retrying.`);
          return 'refused';
        }
      }
      this.ended = true;
      this.pendingEndEvent = null;
      if (ending) trackDungeonEnded(this.current, ending.ranked, 'ended');
      this.queuedSave = null;
      this.progressSaved = true;
      storage?.clearClockCheckpoint();
      if (retireRanked) ranked?.retire(this.current, 'abandoned');
      // The end receipt also lets the outbox recover a failed/offline retirement.
      void ranked?.flushRetirements();
      if (record && this.history) void this.history.record(record).then(saved => {
        if (saved.ok) storage?.acknowledgeEndRecord(record);
      });
      this.dispose();
      return 'ended';
    }, checkOnly ? 'uncertain' : 'refused', !localOnly, {
      waitForPrimary: false,
      reportUnavailable: () => {
        if (!signal?.aborted) this.report('End Run could not get exclusive save access. Try again when the save lock is free.');
      },
    });
  }

  abandonRanked() {
    return this.mutate(() => {
      if (this.current.phase === 'defeat' || !this.ranked?.retire(this.current, 'abandoned')) return false;
      this.report('Ranked attempt abandoned. This journey now continues locally.');
      return true;
    }, false);
  }
  playUnsaved(startingLayout?: FloorDescriptor['generator']) {
    if (!this.storage) return;
    const fresh = !this.started;
    if (this.mode !== 'tutorial' && fresh && startingLayout !== undefined && startingLayout !== this.current.floors[0].descriptor.generator) {
      this.current = freshLocalDungeon(this.current.id, this.current.seed, startingLayout);
    }
    this.unsaved = true; this.started = true;
    if (fresh) trackDungeonStarted(this.current, false, false);
    this.report('Playing unsaved. Floor travel requires saving; open Save recovery.');
  }
  private publishSpatial(candidate: ReturnType<typeof stepDungeon>, input?: RankedDungeonInput, preparation = false, pickup: PickupMode = 'manual') {
    if (!candidate.ok) { this.report(`Movement refused: ${{guardianLocked:'Clear the Normal marker first',blockedStep:'Choose an adjacent walkable cell',staleBoundary:'The floor changed; choose again',wrongPhase:'Finish the current encounter or reward first',remoteEncounter:'Walk onto the available encounter marker',resourceLimit:'Progress has reached a storage or counter limit'}[candidate.reason] ?? 'This step is unavailable'}. Nothing changed.`); return false; }
    const traveling = candidate.state.depth !== this.current.depth;
    if (traveling && this.unsaved) { this.report('Travel requires saving. Open Save recovery to retry or export.'); return false; }
    if (this.storage && !this.unsaved) {
      if (input) this.ranked?.record(input);
      const saved = this.write(candidate.state);
      if (!saved.ok) { if (input) this.ranked?.rewindPending(); this.report(`${preparation ? 'Item choice' : traveling ? 'Travel' : 'Movement'} not published: ${saved.reason}. Current ${preparation ? 'progress' : 'floor'} retained; open Save recovery to retry or export.`); return false; }
    }
    const feedback = candidate.state.phase === 'battle' ? '' : [siteFeedback(this.current, candidate.state), pickupFeedback(this.current, candidate.state,
      candidate.state.floors[this.current.depth - 1].position)].filter(Boolean).join(' ');
    const previous = this.current;
    this.battle?.dispose(); this.battle = null; this.current = candidate.state; this.started = true; this.review = null;
    this.progressSaved = this.storage !== null && !this.unsaved;
    // Only a published candidate counts as progress; refusals returned above.
    const entered = trackDungeonProgress(previous, this.current, this.ranked?.isActive ?? false, pickup);
    if (entered) this.openedEncounter = entered;
    if (traveling) this.victoryNotice = '';
    const status = !this.storage ? 'Testing dungeon. Progress resets on reload.' : this.unsaved ? 'Playing unsaved. Floor travel requires saving; open Save recovery.' :
      preparation ? 'Dungeon saved on this device' : traveling ? 'Travel saved on this device' : 'Exploration saved on this device';
    this.report(status, feedback);
    if (dungeonMaterialSourcesHere(this.current).length) void this.collectMaterials();
    return true;
  }
  /**
   * Claim crafting materials under the party into the account, then leave what did not fit on the ground.
   * The account records what each source has given, so a crash before the dungeon save cannot grant twice;
   * the next load or step settles the material source. Single-flight per session.
   */
  collectMaterials(): Promise<boolean> {
    this.materialClaim ??= this.collectMaterialsNow().finally(() => { this.materialClaim = null; });
    return this.materialClaim;
  }
  private async collectMaterialsNow(): Promise<boolean> {
    const storage = this.storage, provider = this.materialAccount;
    if (!dungeonMaterialSourcesHere(this.current).length || this.disposed || this.ended) return false;
    // The step that got here may have picked up an item too.
    const pickedUp = this.lootMessage;
    const tell = (text: string) => { if (!this.disposed) this.report(this.message, [pickedUp, text].filter(Boolean).join(' ')); };
    // A lost reply may already have credited this source. A signed-out
    // continuation has no proof either way and must never offer it to a guest.
    if (this.current.profileStash) {
      if (!this.hasRankedShop || !this.serializeWrite || !storage) {
        tell('Profile materials stay on the ground. Sign in as the dungeon owner and reload to check the pickup.');
        return false;
      }
      const held = new Promise<boolean>(resolve => {
        const unavailable = () => {
          tell('Could not confirm profile materials. Return to this cell or reload to check the pickup.');
          resolve(false);
        };
        this.serializeWrite!(async () => {
          try {
            const source = this.current, primary = this.expectedPrimary;
            const owns = () => !this.disposed && this.hasRankedShop && this.current.id === source.id &&
              this.current.revision === source.revision && this.current.depth === source.depth &&
              typeof primary === 'string' && !this.expectedBackup && storage.matchesRankedPrimary(primary);
            const visit = this.ranked?.shopVisit(source, owns);
            const result = await visit?.collect(source);
            if (!result || !owns()) return unavailable();
            if (!result.claims.length) {
              tell(materialPickupFeedback([], result.refused));
              return resolve(false);
            }
            const settled = settleDungeonMaterialPickup(this.current, result.claims);
            if (!settled.ok || !this.write(settled.state).ok) return unavailable();
            this.current = settled.state;
            tell(result.recovered ? 'Materials already reached your profile.' : materialPickupFeedback(result.accepted, result.refused));
            resolve(true);
          } catch { unavailable(); }
        }, unavailable);
      });
      this.pendingWrite = held;
      return held;
    }
    const account = this.savesProgress && !this.ranked?.isActive ? provider?.() ?? null : null;
    if (!account || account.source === 'profile') {
      tell('Crafting materials stay on the ground: pickup is not available for this dungeon.');
      return false;
    }
    if (!storage || !this.serializeWrite) return false;
    const held = new Promise<boolean>(resolve => {
      // Never acquire a Dungeon lock from an account updater. Both Dungeon
      // locks are held before queuing AccountStorage and through final CAS.
      this.serializeWrite!(async () => {
        try {
          // Saves queued ahead of this one have landed, such as the clock Continue recovers. Claim against what they left.
          const source = this.current, primary = this.expectedPrimary, sources = dungeonMaterialSourcesHere(source);
          if (!sources.length || typeof primary !== 'string') return resolve(false);
          const sameOwner = () => !this.disposed && !this.ended && this.savesProgress && !this.ranked?.isActive &&
            this.current === source && this.savedRevision === source.revision && this.expectedPrimary === primary &&
            this.expectedBackup === undefined && this.materialAccount === provider && provider?.() === account;
          if (!sameOwner()) return resolve(false);
          const status = storage.accountStatus(source.id);
          if (status !== 'open') {
            if (status === 'closed') tell('Crafting materials stay on the ground: this dungeon was replaced by a newer one.');
            return resolve(false);
          }
          const reviewed = storage.inspect();
          if (inspectionIssue(reviewed) || reviewed.primary.status !== 'valid' || reviewed.primary.text !== primary ||
              hashJson(reviewed.primary.state) !== hashJson(source)) return resolve(false);
          const stillOwned = () => {
            if (!sameOwner() || storage.accountStatus(source.id) !== 'open') return false;
            const current = storage.inspect();
            return sameDungeonSlot(current.primary,reviewed.primary) && sameDungeonSlot(current.backup,reviewed.backup);
          };
          // Close every dungeon that no longer has a save, so its ledger can go with the next grant.
          const saved = [reviewed.primary, reviewed.backup].flatMap(slot => slot.status === 'valid' ? [slot.state.id] : []);
          const loaded = await account.load();
          // The account lock can be queued while auth or the tab changes. Closing is permanent, so check again first.
          if (!stillOwned()) return resolve(false);
          const closed = loaded.ok ? loaded.inventory.dungeons.map(ledger => ledger.id)
            .filter(id => id !== source.id && !saved.includes(id) && storage.closeAccount(id)) : [];
          const claims: DungeonMaterialClaim[] = [], accepted: MaterialAmount[] = [], refused: MaterialAmount[] = [];
          let note = '';
          for (const offered of sources) {
            if (!stillOwned()) break;
            let outcome: MaterialPickupResult | null = null;
            const written = await account.mutate(inventory => {
              // The account lock can be queued while auth, the tab or the
              // retained primary changes. A denied callback must not write.
              if (!stillOwned()) throw Error('Material pickup no longer owns this save');
              const result = claimMaterialPickup(inventory, source.id, { key: offered.id.slice(source.id.length + 1), materials: offered.materials! });
              outcome = result;
              return result.ok && result.accepted.length ? forgetDungeons(result.inventory, closed) : inventory;
            });
            const claimed = outcome as MaterialPickupResult | null;
            if (!written.ok || !claimed?.ok) {
              note = 'Crafting materials remain on the ground. Review saved progress before retrying.';
              break;
            }
            refused.push(...claimed.left);
            accepted.push(...claimed.accepted);
            const onGround = offered.materials!.reduce((sum, pile) => sum + pile.remaining, 0);
            const units = (amounts: readonly MaterialAmount[]) => amounts.reduce((sum, { quantity }) => sum + quantity, 0);
            if (units(claimed.left) === onGround) continue; // No Dungeon backup rotation when nothing left the ground.
            if (units(claimed.left) + units(claimed.accepted) < onGround) note = 'Some materials here had already reached your account.';
            claims.push({ lootId: offered.id, before: offered.materials!, refused: claimed.left });
          }
          const feedback = [materialPickupFeedback(accepted, refused),note].filter(Boolean).join(' ');
          if (!claims.length) {
            if (feedback) tell(feedback);
            return resolve(false);
          }
          if (!stillOwned()) return resolve(false); // The account's ledger settles this source on the next try.
          const settled = settleDungeonMaterialPickup(source,claims);
          if (!settled.ok) return resolve(false);
          // stillOwned checked the exact backup under both locks. This is
          // a primary-owned write, not the primary-first backup-continue path.
          const written = this.write(settled.state);
          if (!written.ok) {
            tell('Materials reached your account; the ground will update after Save recovery.');
            return resolve(false);
          }
          this.current = settled.state;
          tell(feedback);
          resolve(true);
        } catch {
          tell('Crafting materials remain on the ground. Review saved progress before retrying.');
          resolve(false);
        }
      }, () => {
        tell('Crafting materials remain on the ground: the save is busy in another tab.');
        resolve(false);
      });
    });
    this.pendingWrite = held;
    return held;
  }
  private spatialChange(change: () => boolean) {
    return this.mutate(async () => {
      const source = this.current;
      // Either tab can lose the reply. Check the owner's accepted prefix under
      // the writer lock before leaving the workshop or consuming the last slot.
      if (source.profileStash && atWorkshop(source) && this.ranked?.isActive) {
        const visit = this.profileVisit(source);
        const clear = visit && await visit.craft(source).then(order => !order, () => false);
        if (!clear || !this.profileVisit(source)) {
          this.report(this.hasRankedShop
            ? 'Reopen the workshop to check your paid order before moving or changing inventory.'
            : 'Ranked workshop unavailable. Reconnect as the owner or open Save recovery to continue locally.');
          return false;
        }
      }
      return change();
    }, false, !this.unsaved);
  }
  step(command: ExplorationCommand) { return this.spatialChange(() => this.stepNow(command)); }
  private stepNow(command: ExplorationCommand) {
    if (this.disposed || this.tutorialComplete || this.battle && !['ended','disposed'].includes(this.battle.phase)) return false;
    const source = this.storage && !this.current.stats ? { ...this.current, stats: freshRunStats('since-upgrade') } : this.current;
    const candidate = playableStep(source, command, this.mode);
    const input = { type: 'walk', destination: command.destination } as const;
    if (candidate.ok && this.capturePlaytime()) return this.publishSpatial({ ...candidate,
      state: { ...candidate.state, stats: { ...candidate.state.stats!, activeMs: this.current.stats!.activeMs } } }, input);
    return this.publishSpatial(candidate, input);
  }
  autoCollect(intent: DungeonAutoCollectIntent, isCurrent: () => boolean) {
    return this.spatialChange(() => {
      // This runs inside the same exclusive write boundary as manual movement.
      // A user interaction while waiting for the lock must win the race.
      if (this.disposed || !isCurrent() || this.battle && !['ended', 'disposed'].includes(this.battle.phase)) return false;
      if (this.storage && !this.unsaved && this.savedRevision !== this.current.revision) {
        this.report('', 'Loot remains on the ground. Open Save recovery before automatic collection.');
        return false;
      }
      const source = this.storage && !this.current.stats ? { ...this.current, stats: freshRunStats('since-upgrade') } : this.current;
      const candidate = autoCollectDungeon(source, intent, this.mode, playableStep);
      if (!candidate.ok) {
        this.report('', candidate.reason === 'capacity'
          ? 'Inventory full. Loot remains on the ground; the party has not moved.'
          : candidate.reason === 'trappedLoot' ? 'Loot remains on the ground, on top of an armed trap.'
          : 'Loot remains on the ground. Automatic movement was canceled.');
        return false;
      }
      const input = { type: 'walk', destination: intent.destination } as const;
      if (this.capturePlaytime()) return this.publishSpatial({ ...candidate,
        state: { ...candidate.state, stats: { ...candidate.state.stats!, activeMs: this.current.stats!.activeMs } } }, input, false, 'auto');
      return this.publishSpatial(candidate, input, false, 'auto');
    });
  }
  async startEncounter() {
    // This battle already passed encounter admission. Opening it leaves pending saves on the writer queue.
    if (this.current.phase === 'battle') return this.startEncounterNow();
    return this.mutate(() => this.startEncounterNow(), null, !this.unsaved);
  }
  private startEncounterNow(): BattleSession | null {
    if (this.disposed) return null;
    if (this.battle && !['ended','disposed'].includes(this.battle.phase)) return this.battle;
    if (this.current.phase === 'ready') {
      if (!this.publishSpatial(startDungeonBattle(this.current))) return null;
    }
    if (this.current.phase !== 'battle' || !this.current.activeBattle) return null;
    const entry = this.snapshot, party = productionLedgers(entry);
    const projected = party && productionBattle(entry, party, pins);
    const source = party ? projected : dungeonBattle(entry);
    if (!source) { reportDungeonFailure('encounter_start', this.current.phase); return null; }
    this.victoryNotice = '';
    let session: BattleSession;
    const accepted = (_state?: BattleState, batch?: AcceptedBattle, decision?: ReplayCommand) => {
      if (this.disposed || this.battle !== session || this.current.phase !== 'battle') return;
      this.capturePlaytime(session.state.outcome === 'ongoing' ? undefined : false);
      const next: ReturnType<typeof acceptDungeonBattle> = projected && party
        ? acceptProductionBattle(this.current, session.state, projected, party, pins)
        : acceptDungeonBattle(this.current, session.state);
      if (!next.ok) {
        reportDungeonFailure('run_boundary', this.current.phase);
        session.dispose();
        this.boundaryError = `Dungeon boundary rejected: ${next.reason}. Open Save recovery to continue`;
        this.report(this.message);
        return;
      }
      if (session.state.outcome === 'playerWin') {
        const levelUp = levelUpFeedback(this.current.party, next.state.party, next.state.classStats !== undefined);
        const recovery = next.recovery?.map(({ heroId, hp, revived }) => {
          const name = heroId[0].toUpperCase() + heroId.slice(1);
          return revived ? `${name} revived at ${hp} HP.` : `${name} recovered ${hp} HP.`;
        }) ?? [];
        this.victoryNotice = ['Victory! Encounter cleared.', ...recovery, ...(levelUp ? [`${levelUp}.`] : [])].join(' ');
      }
      const previous = this.current;
      this.current = this.storage && batch ? { ...next.state, stats: acceptBattleStats(
        this.current.stats ?? freshRunStats('since-upgrade'), dungeonProgressStats(this.current).battlesWon, batch) } : next.state;
      // The outcome is accepted here; its follow-up save is reported separately if it fails.
      trackDungeonProgress(previous, this.current, this.ranked?.isActive ?? false, 'manual', session.state, () => this.ownsRanked(previous));
      if (decision) this.ranked?.record({ type: 'combat', decision });
      this.review = null;
      if (session.state.outcome !== 'ongoing') this.completedBattle = { entry, selection: source.selection, state: session.state, replay: session.replay, continuation: session.continuation, events: session.events };
      const intent = victoryAutoCollectIntent(previous, this.current);
      if (intent) { try { this.onVictory?.(intent); } catch { /* Observers cannot undo an accepted victory. */ } }
      this.save();
    };
    // A persisted boundary resumes; fresh entry retains its canonical replay origin.
    try {
      session = new BattleSession(source.catalog, this.current.activeBattle, this.current.activeBattle.seed, accepted,
        entry.activeBattle!.commandCount === 0, source.battlefield);
    } catch (cause) {
      reportDungeonFailure('encounter_start', this.current.phase);
      throw new EncounterStartError(cause);
    }
    this.battle = session; session.progression = structuredClone(this.current.party);
    // A battle this document did not enter is a restored active battle; report it once per opening.
    const encounter = dungeonEncounterKey(this.current);
    if (encounter !== this.openedEncounter) { this.openedEncounter = encounter; trackDungeonEncounterResumed(this.current, this.ranked?.isActive ?? false); }
    if (session.state.outcome !== 'ongoing') { accepted(); return null; }
    return session;
  }
  dispatch(command: DungeonItemCommand) {
    return this.spatialChange(() => this.dispatchNow(command));
  }
  private dispatchNow(command: DungeonItemCommand) {
    if (this.disposed || this.battle && !['ended','disposed'].includes(this.battle.phase)) return false;
    if (command.type === 'takeFromStash' && this.current.profileStash &&
        (!this.ranked?.canBorrow(this.current, command.gear) || !this.storage?.matchesRankedPrimary(this.expectedPrimary))) {
      this.report('This gear is unavailable for the saved ranked attempt.');
      return false;
    }
    const party = productionLedgers(this.current);
    const next = party ? dungeonItemWith(this.current, command, advanceProductionWorld(party, pins)) : dungeonItem(this.current, command);
    if (!next.ok) { this.report(`Choice refused: ${next.reason}. Nothing changed.`); return false; }
    // Replay supplies fresh boundary identifiers before dispatching the same item choice.
    const { runId, revision, itemRevision, encounterId, boundaryId, ...choice } = { ...command, ...dungeonBoundary(this.current) };
    const input = { type: 'item', choice } as const;
    if (this.capturePlaytime()) return this.publishSpatial({ ...next,
      state: { ...next.state, stats: { ...this.current.stats! } } }, input, true);
    return this.publishSpatial(next, input, true);
  }
  inspect() {
    if (!this.storage) throw Error('Testing dungeons have no save storage');
    const review = this.storage.inspect(); this.review = review;
    const issue = inspectionIssue(review);
    if (issue) reportDungeonFailure('save_read', this.current.phase, issue);
    return review;
  }
  /**
   * `rankedStart` marks adopting a ranked run whose replacement was already saved by an
   * interrupted start: it counts as that run's start (deduplicated by run), not a Continue.
   */
  continue(review: DungeonInspection, slot: DungeonSlot | null = resumableDungeonSlot(review), rankedStart = false) {
    if (!this.storage || this.disposed || review !== this.review || slot === null) return false;
    const selected = resumableDungeonSave(review, slot);
    if (!selected || !this.storage.acknowledge(review)) return false;
    // Explicit Continue abandons this live lineage, including its staged clock.
    if (this.started) this.storage.clearClockCheckpoint();
    this.adoptSavedDungeon(review, slot, selected);
    if (rankedStart) trackDungeonStarted(this.current, true, true);
    else trackDungeonContinued(this.current, slot, this.ranked?.isActive ?? false);
    this.report(slot === 'backup' ? 'Continued backup; some progress may be lost.' : 'Continued saved dungeon');
    const recovered = this.storage.clockCheckpoint(this.current.id, review.primary.text, this.expectedBackup);
    if (recovered > this.savedActiveMs) {
      this.current = { ...this.current, stats: { ...(this.current.stats ?? freshRunStats('since-upgrade')), activeMs: recovered } };
      void this.save(true);
    }
    if (this.ranked?.isActive && this.current.phase === 'battle') void this.save(true);
    if (this.history) void this.history.resume(this.current.id, dungeonRunRecord(this.current, this.history.now()));
    if (this.current.workshops) void this.recoverCraft();
    // Settle a material source whose account claim landed before an interrupted dungeon save.
    if (dungeonMaterialSourcesHere(this.current).length) void this.collectMaterials();
    return true;
  }
  reconcileSavedDefeat() {
    if (!this.storage || !this.savesProgress || !this.hasUnsavedProgress || this.current.phase !== 'defeat') return;
    const encoded = encodeDungeon(this.current);
    if (!encoded.ok) return;
    const primary = this.storage.inspect().primary;
    if (primary.status !== 'valid' || primary.text !== encoded.text) return;
    // Admission can be denied before save() sees the other writer's commit.
    this.expectedPrimary = primary.text;
    this.expectedBackup = undefined;
    this.savedRevision = this.current.revision;
    this.savedActiveMs = this.current.stats?.activeMs ?? 0;
    this.progressSaved = true;
    this.report('Dungeon saved on this device');
  }
  pendingDefeat() {
    if (!this.savesProgress || this.current.phase !== 'defeat' || this.expectedPrimary === undefined) return null;
    const encoded = encodeDungeon(this.current);
    if (!encoded.ok) return null;
    const backup = this.expectedBackup;
    const ranked = this.ranked?.defeatEvidence(this.current);
    return {
      terminal: encoded.text,
      primaryDigest: this.expectedPrimary === null ? null : hashCanonical(this.expectedPrimary),
      ...(backup?.status === 'valid' ? { backupDigest: hashJson([backup.text, backup.checkpoint ?? null]) } : {}),
      ...(ranked ? { ranked } : {}),
    };
  }
  restoreDefeat(review: DungeonInspection, id: string, revision: number, pending?: ReturnType<DungeonSession['pendingDefeat']>) {
    if (!this.storage || this.disposed || this.started || review !== this.review ||
        !pending || typeof pending.terminal !== 'string') return false;
    const slot = review.primary.status === 'valid' ? 'primary' : 'backup';
    const selected = review[slot];
    if (selected.status === 'valid' && selected.state.phase === 'defeat' &&
        selected.state.id === id && selected.state.revision === revision) {
      // Two tabs can resolve different battles at the same run revision.
      if (selected.text !== pending.terminal || !this.storage.acknowledge(review)) return false;
      this.adoptSavedDungeon(review, slot, selected);
      this.report('Dungeon saved on this device');
      if (this.ranked?.isActive) void this.save(true);
      return true;
    }
    // A queued defeat may only advance the exact save boundary from which it was accepted.
    const primaryDigest = review.primary.text === null ? null : hashCanonical(review.primary.text);
    if (primaryDigest !== pending.primaryDigest) return false;
    const previousSlot = pending.backupDigest === undefined ? 'primary' : 'backup';
    const previous = resumableDungeonSave(review, previousSlot);
    if (!previous || (previousSlot === 'backup' &&
        pending.backupDigest !== hashJson([previous.text, previous.checkpoint ?? null]))) return false;
    const terminal = decodeDungeon(pending.terminal);
    if (!terminal.ok || terminal.state.phase !== 'defeat' || terminal.state.id !== id || terminal.state.revision !== revision ||
        previous.state.id !== id || previous.state.seed !== terminal.state.seed || previous.state.revision >= revision ||
        !this.storage.acknowledge(review)) return false;
    this.adoptSavedDungeon(review, previousSlot, previous);
    this.current = terminal.state;
    this.ranked?.recoverDefeat(previous.state, terminal.state, previousSlot === 'backup', pending.ranked);
    void this.save();
    return true;
  }
  private adoptSavedDungeon(review: DungeonInspection, slot: DungeonSlot, selected: Extract<DungeonInspection[DungeonSlot], { status: 'valid' }>) {
    this.battle?.dispose(); this.battle = null; this.current = structuredClone(selected.state); this.expectedPrimary = review.primary.text; this.unsaved = false; this.progressSaved = true; this.review = null;
    this.queuedSave = null;
    this.expectedBackup = slot === 'backup' ? selected : undefined;
    this.started = true; this.boundaryError = ''; this.savedRevision = this.current.revision; this.openedEncounter = null;
    this.savedActiveMs = selected.state.stats?.activeMs ?? 0;
    this.attachSavedDungeon(slot === 'backup');
    this.victoryNotice = '';
  }
  retryWouldReplaceSave(review: DungeonInspection) {
    if (this.current.phase !== 'defeat' && hasSavedDungeonDefeat(review, this.current.id)) return false;
    const { primary, backup } = review;
    const saved = primary.status === 'missing' ? backup : primary;
    if (saved.status !== 'valid') return false;
    const expectedBackup = this.expectedBackup;
    const expected = primary.status === 'missing'
      ? expectedBackup?.status === 'valid' && saved.text === expectedBackup.text && saved.checkpoint === expectedBackup.checkpoint
      : saved.text === this.expectedPrimary;
    if (expected) return false;
    const current = encodeDungeon(this.current);
    return !current.ok || saved.checkpoint !== undefined || current.text !== saved.text;
  }
  retry(review: DungeonInspection, replaceConfirmed = false) {
    this.recordEnding();
    return this.mutate(() => this.retryNow(review, replaceConfirmed), false);
  }
  private retryNow(review: DungeonInspection, replaceConfirmed: boolean) {
    if (!this.storage || this.disposed) return false;
    if (review !== this.review || !this.storage.acknowledge(review)) {
      this.report('The saved dungeon changed. Open Save recovery to review its latest progress.');
      return false;
    }
    if (!replaceConfirmed && this.retryWouldReplaceSave(review)) {
      this.report('The saved dungeon differs from this tab’s progress. Review the replacement in Save recovery.');
      return false;
    }
    this.expectedPrimary = review.primary.text;
    if (this.expectedBackup) this.expectedBackup = review.backup.status === 'valid' ? review.backup : undefined;
    this.review = null;
    return this.saveNow({ retryUnsaved: true });
  }
  private liveExports(review: DungeonInspection) {
    const values: { label: string; text: string }[] = [];
    if (this.started) {
      const current = encodeDungeon(this.current);
      if (current.ok) values.push({ label: 'current progress', text: current.text });
    }
    for (const slot of ['primary','backup'] as const) {
      const reviewed = review[slot];
      if (reviewed.text === null) continue;
      if (reviewed.status === 'valid' && reviewed.checkpoint) {
        const exact = encodeDungeon(reviewed.state);
        if (exact.ok) {
          values.push({ label: 'backup save', text: exact.text }, { label: 'pre-fog backup save', text: reviewed.text });
          continue;
        }
      }
      values.push({ label: `${slot} save`, text: reviewed.text });
    }
    return values;
  }
  exports(review: DungeonInspection) {
    if (!this.storage) return [];
    const live = this.liveExports(review);
    const retained = this.retained.filter(copy => !live.some(value => value.label === copy.label && value.text === copy.text));
    return [...live, ...retained.map(({ label, text }, index) => ({
      label: `retained ${label} (copy ${index + 1})`, text,
    }))];
  }
  private retainExports(review: DungeonInspection) {
    for (const value of this.liveExports(review)) {
      if (!this.retained.some(copy => copy.label === value.label && copy.text === value.text)) this.retained.push(value);
    }
  }
  remove(slot: DungeonSlot, review: DungeonInspection) { return this.mutate(() => this.removeNow(slot, review), false, true, { failureCode: 'save_remove' }); }
  private removeNow(slot: DungeonSlot, review: DungeonInspection) {
    if (!this.storage || this.disposed || review !== this.review) return false;
    if (removingDungeonSaveWouldReopenRun(this.storage.inspect(), slot)) {
      this.report('Remove the earlier checkpoint before removing the defeated save.');
      return false;
    }
    this.retainExports(review);
    this.progressSaved = false;
    this.savedRevision = null;
    const reviewed = review[slot];
    const result = this.storage.remove(slot, reviewed.text, reviewed.status === 'valid' ? reviewed.checkpoint ?? null : null);
    this.review = null;
    if (!result.ok) reportDungeonFailure('save_remove', this.current.phase, classifySaveIssue(result.reason));
    this.report(result.ok ? 'Reviewed save removed. Retry saving to preserve current progress.' : `Removal refused: ${result.reason}`); return result.ok;
  }
  async replace(review: DungeonInspection, id: string, seed: number, admission?: RankedDungeonAdmission,
    startingLayout?: FloorDescriptor['generator']): Promise<boolean> {
    if (!this.storage || this.disposed || review !== this.review) return false;
    const expected = this.current;
    const selected = review.primary.status === 'valid' ? review.primary.state : review.backup.status === 'valid' ? review.backup.state : null;
    const old = this.started && (!selected || selected.id === this.current.id) ? this.current : selected;
    const recordedAt = this.history?.now();
    const record = old && !this.storage.ended(old.id) && recordedAt !== undefined ? dungeonRunRecord(old, recordedAt, true) : null;
    const other = this.started && old && old.id !== this.current.id && !this.storage.ended(this.current.id) && recordedAt !== undefined
      ? dungeonRunRecord(this.current, recordedAt, true) : null;
    const perform = async () => {
      if (this.current !== expected) { this.report('Reset refused: the dungeon changed while confirming. Review again.'); return false; }
      return this.mutate(() => {
        // End Run may commit while replacement waits for history or the writer lock.
        if ([record, other].some(row => row && this.storage?.ended(row.id))) {
          this.report('Reset refused: a reviewed dungeon has ended. Review saved progress again.');
          return false;
        }
        return this.current === expected && this.replaceNow(review, id, seed, old, admission, startingLayout);
      }, false, true, { failureCode: 'save_reset' });
    };
    return this.history ? this.history.replace(record, id, perform, other) : perform();
  }
  private replaceNow(review: DungeonInspection, id: string, seed: number, old: DungeonState | null, admission?: RankedDungeonAdmission,
    startingLayout?: FloorDescriptor['generator']) {
    if (!this.storage || this.disposed || review !== this.review || id === this.current.id) return false;
    if (this.mode === 'tutorial' ? !!admission : !admission && seed === this.current.seed) return false;
    if (admission && !isPlayableDungeonAdmission(admission, admission.playerId)) {
      this.report('The ranked admission has an unsupported ruleset.');
      return false;
    }
    let next = this.mode === 'tutorial' ? freshDungeonTutorial(id)
      : admission ? freshRankedDungeon(id, seed, rankedShopRuleset(admission.rulesetId) ?? playableDungeonRuleset(admission.rulesetId)!) : freshLocalDungeon(id, seed, startingLayout);
    // Only a player with an account to keep them in finds materials and can use the gear stash.
    const materialStore = this.mode !== 'tutorial' && !admission && this.materialAccount?.();
    if (materialStore && materialStore.source !== 'profile') next = { ...withMaterials(next), gearRarity: DUNGEON_GEAR_RARITY, shops: MATERIAL_SHOP, workshops: WORKSHOPS };
    if (admission?.rulesetId === pins.id) {
      const party = productionRoster(next, next.party.map(hero => freshClassFeatLedger(hero.heroId)), pins);
      if (!party) return false;
      next = { ...next, party };
    }
    if (admission && !this.ranked?.begin(admission, next)) {
      reportDungeonFailure('save_reset', this.current.phase, 'unavailable');
      this.report('Ranked replay storage is unavailable.');
      return false;
    }
    this.retainExports(review);
    const ranked = this.ranked;
    const prepare = old && old.phase !== 'defeat' && ranked
      ? () => ranked.stageReplacement(old, id) : undefined;
    const result = this.storage.replace(review, next, prepare);
    this.review = null;
    if (!result.ok) {
      reportDungeonFailure('save_reset', this.current.phase, classifySaveIssue(result.reason));
      this.report(`Reset refused: ${result.reason}. Review saved progress before retrying.`);
      return false;
    }
    const ended = [old, this.started && old?.id !== this.current.id ? this.current : null];
    // A defeated or already ended run reported its end; any other discarded run ends with this accepted replacement.
    for (const state of ended) if (state && state.phase !== 'defeat' && !this.storage.ended(state.id)) trackDungeonEnded(state, this.ownsRanked(state), 'replaced');
    const retired = ended.map(state => !state || state.phase === 'defeat' || !this.ranked?.owns(state) ||
      this.ranked.retire(state, 'replaced')).every(Boolean);
    this.reset(next);
    this.ranked?.attach(next);
    this.expectedPrimary = this.storage.lastSavedText();
    this.progressSaved = true; this.savedRevision = next.revision; this.savedActiveMs = 0;
    this.storage.clearClockCheckpoint();
    trackDungeonStarted(next, !!admission, true);
    this.report(retired ? 'Dungeon saved on this device' : 'Dungeon saved. The previous ranked attempt could not be closed.');
    return true;
  }
  /** Testing restart has no durable replacement or recovery step. */
  restart(id: string, seed: number) {
    if (this.storage || this.disposed) return false;
    this.reset(freshDungeon(id, seed)); this.report('Testing dungeon. Progress resets on reload.'); return true;
  }
  private reset(next: DungeonState) {
    this.battle?.dispose(); this.battle = null; this.current = next; this.expectedPrimary = null; this.completedBattle = null; this.review = null; this.unsaved = false;
    this.queuedSave = null; this.started = true; this.boundaryError = ''; this.openedEncounter = null;
    this.victoryNotice = '';
    this.expectedBackup = undefined;
  }
}
