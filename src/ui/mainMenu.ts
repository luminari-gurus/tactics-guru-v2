import { rosterName } from './rosterName';
import { leaderboardAccess, leaderboardConfiguredForBrowser } from '../accounts/leaderboardFlag';
import { inspectMenuSave } from '../app/menuSaves';
import { RunHistory } from '../app/RunHistory';
import { readRunRecord, type RunRecord } from '../domain/runRecords';
import { bestiaryHref, practiceHref, dungeonTutorialHref, menuGameHref, otherModeHref } from '../app/routes';
import { createDungeonStorage, resumableDungeonSlot } from '../persistence/dungeonStorage';
import { captureMenuDungeonReview } from '../app/newDungeonEntry';
import { mountTelemetryPreferences } from '../telemetry/preferences';
import { mountCombatControlsPreference } from './combatControls';
import { mountAudioPreferences } from './audioPreferences';
import { mountCutscenePreference } from './cutscenePreference';
import { mountAutoCollectLootPreference } from './autoCollectLootPreference';
import { mountAutoEndTurnPreference } from './autoEndTurnPreference';
import { mountClassGuidancePreferences } from './classGuidancePreferences';
import { mountCombatPacePreference } from './combatPacePreference';
import { mountDungeonStartingLayoutPreference } from './dungeonStartingLayoutPreference';
import type { AccountCallback } from '../accounts/links';
import { RankedDungeonCapture } from '../persistence/rankedDungeonCapture';
import { createDungeonStandingsReader, createPlayerAccount, type PlayerProfile } from '../accounts/playerAccount';
import { mountPlayerAccount } from './playerAccount';
import { setNotice } from './notice';
import { showRankedFinishReceipts, watchRankedFinishes } from './rankedFinishes';
import { mountDungeonStandings } from './dungeonStandings';
import { mountRunRecords } from './runRecords';
import './theme/theme.css';
import './mainMenu.css';
export const menuDefinition = [
  { id: 'continue', label: 'Continue' }, { id: 'new', label: 'New Game' },
  { id: 'records', label: 'Hall of Records' }, { id: 'settings', label: 'Settings' },
] as const;
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag); if (text) node.textContent = text; return node;
}
function bestiaryPanel(returnTo?: string) {
  const bestiary = element('details');
  bestiary.className = 'bestiary';
  const summary = element('summary', 'Bestiary · Practice battles');
  const choices = element('div');
  bestiary.append(summary, choices);
  bestiary.ontoggle = async () => {
    if (!bestiary.open) return;
    choices.replaceChildren(element('p', 'Loading opponents…'));
    try {
      const { discoveredOpponents } = await import('../app/bestiary');
      if (!bestiary.isConnected || !bestiary.open) return;
      const entries = discoveredOpponents();
      choices.replaceChildren(element('p', !entries ? 'Bestiary storage unavailable on this device.'
        : !entries.length ? 'Meet opponents in a dungeon to unlock practice on this device.'
        : 'Fresh level-one party. No saves, rewards or scores. Reload starts over.'));
      for (const { id, enemies } of entries ?? []) {
        const link = element('a');
        const title = rosterName(id.replace(/_v\d+$/, ''));
        link.append(element('strong', `Practice: ${title}`), element('span', enemies.map(rosterName).join(', ')));
        link.href = practiceHref(id, import.meta.env.BASE_URL);
        link.onclick = () => window.history.replaceState(window.history.state, '', bestiaryHref(id, import.meta.env.BASE_URL));
        choices.append(link);
        if (id === returnTo) link.focus();
      }
      returnTo = undefined;
    } catch { choices.replaceChildren(element('p', 'Could not load the Bestiary. Close and reopen to retry.')); }
  };
  bestiary.open = returnTo !== undefined;
  return bestiary;
}
const pendingDefeatPrefix = 'tactics-guru:pending-defeat-history:';
function retryDefeatHistory(history: RunHistory, record: RunRecord | null) {
  if (record) {
    try { sessionStorage.setItem(pendingDefeatPrefix + record.id, JSON.stringify(record)); }
    catch { void history.record(record); }
  }
  let keys: string[];
  try { keys = Object.keys(sessionStorage).filter(key => key.startsWith(pendingDefeatPrefix)); }
  catch { return; }
  for (const key of keys) {
    try {
      const text = sessionStorage.getItem(key);
      const queued = text === null ? null : readRunRecord(JSON.parse(text));
      if (queued?.mode !== 'dungeon' || queued.outcome !== 'defeat' || key !== pendingDefeatPrefix + queued.id) continue;
      void history.record(queued).then(result => {
        if (!result.ok) return;
        try {
          if (sessionStorage.getItem(key) === text) sessionStorage.removeItem(key);
        } catch { /* Replaying an already recorded defeat is safe. */ }
      });
    } catch { /* Ignore invalid or unavailable retry entries. */ }
  }
}

export async function startMainMenu(accountCallback: AccountCallback | null = null) {
  document.title = 'Tactics Guru';
  document.body.classList.add('main-menu-page', 'terrain');
  for (const id of ['game', 'battle-shell']) document.getElementById(id)!.hidden = true;
  const main = element('main'); main.id = 'main-menu';
  const art = element('picture');
  const wide = element('source');
  wide.media = '(orientation: landscape)';
  wide.srcset = `${import.meta.env.BASE_URL}menu/doorway.webp`;
  const backdrop = element('img');
  backdrop.className = 'menu-backdrop';
  backdrop.alt = '';
  art.append(wide, backdrop);
  backdrop.src = `${import.meta.env.BASE_URL}menu/dawn.webp`;
  const content = element('div'); content.className = 'menu-content';
  const title = element('h1', 'Tactics Guru'); title.className = 'menu-title';
  const titleImage = element('img'); titleImage.src = `${import.meta.env.BASE_URL}menu/title.webp`; titleImage.alt = 'Tactics Guru'; titleImage.width = 2172; titleImage.height = 724;
  titleImage.onload = () => title.replaceChildren(titleImage);
  const nav = element('nav'); nav.setAttribute('aria-label', 'Main menu');
  const status = element('p'); status.className = 'menu-save-summary'; status.setAttribute('role', 'status');
  const dialog = element('dialog'); dialog.className = 'menu-dialog terrain'; dialog.setAttribute('aria-labelledby', 'menu-dialog-title');
  const heading = element('h2'); heading.id = 'menu-dialog-title';
  const body = element('div'); const close = element('button', 'Close'); close.type = 'button';
  body.className = 'menu-dialog-body';
  dialog.append(heading, body, close);
  let invoker: HTMLElement | null = null;
  let disposeContent = () => {};
  const restore = () => { if (invoker?.isConnected && !invoker.matches(':disabled')) invoker.focus(); };
  close.onclick = () => dialog.close(); dialog.addEventListener('close', () => { disposeContent(); disposeContent = () => {}; restore(); });
  function show(label: string, fill: () => void) {
    disposeContent(); disposeContent = () => {};
    if (!dialog.open) invoker = document.activeElement as HTMLElement;
    dialog.classList.remove('records-dialog');
    heading.textContent = label; body.replaceChildren(); fill();
    if (dialog.open) close.focus(); else dialog.showModal();
  }
  // Keep keyboard focus in the active dialog, including when WebKit skips buttons.
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const activeDialog = (event.target as HTMLElement).closest('dialog[open]');
    if (!activeDialog) return;
    const controls = [...activeDialog.querySelectorAll<HTMLElement>('button, a[href], input, select, summary')]
      .filter(node => node.closest('dialog') === activeDialog && node.tabIndex >= 0
        && !node.matches(':disabled') && node.checkVisibility());
    if (!controls.length) return;
    const index = controls.indexOf(document.activeElement as HTMLElement);
    const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
      : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
    event.preventDefault();
    controls[next].focus();
  });
  const buttons = new Map<string, HTMLButtonElement>();
  function refresh() {
    const save = inspectMenuSave();
    buttons.get('continue')!.disabled = !save.resumable;
    status.textContent = save.needsRecovery ? 'Some saved data needs recovery. Your saves have been preserved.'
      : save.resumable ? 'Saved progress is available on this device.' : 'Your journey begins here. Saves stay on this device.';
    recovery.hidden = !(save.needsRecovery || save.fromBackup || save.hasDefeatedSave);
    return save;
  }
  function showRecovery() {
    const save = refresh();
    show('Save recovery', () => {
      body.append(element('p', 'Inspect, export or recover your dungeon save.'));
      const link = element('a', `Dungeon${save.fromBackup ? ' · backup (some progress may be lost)' : ''}${save.needsRecovery ? ' · recovery needed' : ''}`);
      link.href = menuGameHref('dungeon', import.meta.env.BASE_URL, 'recovery');
      body.append(link);
    });
  }
  const runHistory = new RunHistory('dungeon');
  const account = createPlayerAccount();
  await account?.ready();
  const readBoard = createDungeonStandingsReader();
  const rankedCapture = account && new RankedDungeonCapture(account);
  let finishReceipts: HTMLElement | undefined;
  const refreshFinishes = () => {
    if (!finishReceipts || !rankedCapture) return;
    if (account?.expiresAt && account.expiresAt > Date.now()) {
      showRankedFinishReceipts(finishReceipts, rankedCapture);
    } else {
      finishReceipts.hidden = true;
      finishReceipts.replaceChildren();
    }
  };
  const retryFinishes = rankedCapture && watchRankedFinishes(rankedCapture, refreshFinishes);
  const retryRankedRetirements = () => { void rankedCapture?.flushRetirements(); };
  if (rankedCapture) {
    retryRankedRetirements();
    window.addEventListener('online', retryRankedRetirements);
    account?.onSessionChanged(() => {
      retryRankedRetirements();
      void retryFinishes?.();
    });
  }
  function showRecords(callback?: AccountCallback, returnTo?: string) {
    show('Hall of Records', () => {
      dialog.classList.add('records-dialog');
      const device = element('section');
      device.setAttribute('aria-label', 'Device records');
      const local = element('div');
      const global = element('section');
      const accountHeader = element('div');
      const accessStatus = element('p');
      accessStatus.setAttribute('role', 'status');
      const rankings = element('div');
      rankings.hidden = true;
      global.append(accessStatus, accountHeader, rankings);
      const standings = readBoard && mountDungeonStandings(rankings, readBoard, account);
      const tabs = element('div');
      let eligible = false;
      let globalSelected = false;
      tabs.className = 'records-tabs';
      tabs.setAttribute('role', 'tablist');
      tabs.setAttribute('aria-label', 'Records views');
      const views = [
        { tab: element('button', 'Local'), panel: local, id: 'local' },
        { tab: element('button', 'Global'), panel: global, id: 'global' },
      ];
      const select = (selected: number) => {
        views.forEach(({ tab, panel }, index) => {
          const active = index === selected;
          tab.tabIndex = active ? 0 : -1;
          tab.setAttribute('aria-selected', String(active));
          panel.hidden = !active;
        });
        globalSelected = selected === 1;
        standings?.setVisible(globalSelected && eligible);
      };
      views.forEach(({ tab, panel, id }, index) => {
        tab.type = 'button';
        tab.id = `records-tab-${id}`;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', `records-view-${id}`);
        panel.id = `records-view-${id}`;
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', tab.id);
        tab.onclick = () => select(index);
        tab.onkeydown = event => {
          if (event.key === 'Home' || event.key === 'End' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            const target = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
            select(target);
            views[target].tab.focus();
          }
        };
        tabs.append(tab);
      });
      body.append(tabs, local, global);
      device.append(element('h3', 'Device records'));
      device.append(bestiaryPanel(returnTo));
      local.append(device);
      select(callback ? 1 : 0);
      const recoverRanked = element('button', 'Recover ranked start');
      recoverRanked.type = 'button';
      recoverRanked.onclick = () => location.assign(menuGameHref('dungeon', import.meta.env.BASE_URL, 'ranked-recovery'));
      const refreshRankedRecovery = () => {
        const owner = account?.rankedOwner;
        recoverRanked.hidden = !owner || (account.expiresAt ?? 0) <= Date.now() || !account.pendingRankedStart(owner);
      };
      const unsubscribeRankedRecovery = account?.onSessionChanged(refreshRankedRecovery);
      refreshRankedRecovery();
      let evaluatedOwner: string | undefined;
      let evaluatedRevision: number | undefined = account?.sessionRevision;
      let flagRequest = 0;
      let currentProfile: PlayerProfile | undefined;
      local.append(recoverRanked);
      if (account) {
        finishReceipts = element('div');
        finishReceipts.setAttribute('role', 'status');
        finishReceipts.setAttribute('aria-label', 'Ranked dungeon finishes');
        finishReceipts.style.whiteSpace = 'pre-line';
        local.append(finishReceipts);
        refreshFinishes();
      }
      const configured = leaderboardConfiguredForBrowser();
      // A restored, verified owner lets the independent flag request overlap
      // profile loading. Never expose rankings until the profile also succeeds.
      const restoredOwner = account?.rankedOwner;
      const restoredRevision = account?.sessionRevision;
      let earlyAccess = configured && restoredOwner ? leaderboardAccess(account) : undefined;
      const disposeAccount = mountPlayerAccount(accountHeader, configured || callback ? account : undefined, callback, profile => {
        currentProfile = profile;
        const revision = account?.sessionRevision;
        if (profile?.id !== evaluatedOwner || revision !== evaluatedRevision) {
          evaluatedOwner = profile?.id;
          evaluatedRevision = revision;
          const request = ++flagRequest;
          eligible = false;
          rankings.hidden = true;
          standings?.setVisible(false);
          standings?.updateProfile();
          finishReceipts?.replaceChildren();
          accountHeader.hidden = !!profile;
          setNotice(accessStatus, profile ? 'Checking leaderboard access…' : '');
          const accessCheck = profile && earlyAccess && profile.id === restoredOwner
            && account?.sessionRevision === restoredRevision ? earlyAccess : undefined;
          earlyAccess = undefined;
          const profileRevision = account?.sessionRevision;
          if (profile) void (async () => {
            const access = await (accessCheck ?? leaderboardAccess(account));
            if (accessCheck && access === 'unavailable' && request === flagRequest
              && account?.rankedOwner === profile.id && account.sessionRevision === profileRevision) {
              return leaderboardAccess(account);
            }
            return access;
          })().then(access => {
            if (request !== flagRequest || account?.rankedOwner !== profile.id
              || account?.sessionRevision !== profileRevision) return;
            eligible = access === 'enabled';
            accountHeader.hidden = !eligible;
            setNotice(accessStatus, eligible ? '' : access === 'disabled'
              ? 'Global leaderboards are unavailable for this player.'
              : 'Could not check leaderboard access. Reopen the Hall of Records to retry.', access === 'unavailable');
            rankings.hidden = !eligible;
            standings?.updateProfile(eligible ? currentProfile : undefined);
            standings?.setVisible(globalSelected && eligible);
          });
        } else if (eligible) standings?.updateProfile(profile);
        refreshFinishes();
        if (profile) retryRankedRetirements();
        void retryFinishes?.();
      });
      const history = element('div');
      device.append(history);
      const disposeRecords = mountRunRecords(history, runHistory.store, runHistory.whenIdle());
      disposeContent = () => {
        flagRequest++;
        finishReceipts = undefined;
        unsubscribeRankedRecovery?.();
        disposeRecords();
        disposeAccount();
        standings?.dispose();
      };
    });
  }
  const actionsMenu: Record<string, () => void> = {
    continue: () => {
      if (refresh().resumable) location.assign(menuGameHref('dungeon', import.meta.env.BASE_URL, 'continue'));
    },
    new: () => {
      const review = createDungeonStorage().inspect();
      const saved = resumableDungeonSlot(review) !== null;
      if (!saved) {
        try { sessionStorage.removeItem('tactics-guru:menu-new-dungeon-review'); } catch { /* The destination rechecks storage. */ }
        location.assign(menuGameHref('dungeon', import.meta.env.BASE_URL, 'new'));
        return;
      }
      show('Start new dungeon?', () => {
        body.append(element('p', 'End this unfinished journey and replace this device’s dungeon save? Replacing an unfinished ranked attempt on your account closes it without a score. Export saved progress first if needed.'));
        const confirm = element('button', 'Start new dungeon'); confirm.type = 'button'; confirm.className = 'tile-harm';
        confirm.onclick = () => {
          try {
            sessionStorage.setItem('tactics-guru:menu-new-dungeon-review', JSON.stringify(captureMenuDungeonReview(review)));
          } catch { /* The destination will request confirmation again. */ }
          location.assign(menuGameHref('dungeon', import.meta.env.BASE_URL, 'new'));
        };
        body.append(confirm);
      });
    },
    records: () => showRecords(),
    settings: () => show('Settings', () => {
      mountAudioPreferences(body);
      mountCombatControlsPreference(body);
      mountCutscenePreference(body);
      const disposePace = mountCombatPacePreference(body);
      mountAutoEndTurnPreference(body);
      mountAutoCollectLootPreference(body);
      const disposeGuidance = mountClassGuidancePreferences(body);
      const disposeLayout = mountDungeonStartingLayoutPreference(body);
      const disposeAccount = account && (account.canConnect || account.sessionUnavailable) ? mountPlayerAccount(body, account, undefined, undefined, true) : undefined;
      disposeContent = () => { disposePace(); disposeGuidance(); disposeLayout(); disposeAccount?.(); };
      mountTelemetryPreferences(body);
    }),
  };
  for (const entry of menuDefinition) {
    const button = element('button', entry.label); button.type = 'button'; button.dataset.menuAction = entry.id;
    button.onclick = () => { button.focus(); actionsMenu[entry.id](); }; buttons.set(entry.id, button); nav.append(button);
  }
  const recovery = element('button', 'Save recovery'); recovery.type = 'button'; recovery.className = 'menu-recovery';
  recovery.onclick = () => { recovery.focus(); showRecovery(); };
  const tutorial = element('a', 'Dungeon tutorial');
  tutorial.href = dungeonTutorialHref(import.meta.env.BASE_URL);
  const secondary = element('nav'); secondary.className = 'menu-secondary'; secondary.setAttribute('aria-label', 'Other modes');
  secondary.append(tutorial);
  for (const [route, label] of [['battle', 'Standalone battle'], ['run', 'Three-encounter run'], ['map', 'Map inspection']] as const) {
    const link = element('a', label); link.href = otherModeHref(route, import.meta.env.BASE_URL); secondary.append(link);
  }
  content.append(title, nav, status, recovery, secondary);
  main.append(art, content); document.body.append(main, dialog); refresh();
  void runHistory.reconcileDungeonDefeat(createDungeonStorage().inspect());
  runHistory.reconcileDungeonEnds();
  let record: RunRecord | null = null;
  let retryHistory = false;
  try {
    const text = sessionStorage.getItem('tactics-guru:defeat-summary');
    if (text) {
      const handoff = JSON.parse(text);
      const candidate = readRunRecord(handoff?.record ?? handoff);
      if (candidate?.mode === 'dungeon' && candidate.outcome === 'defeat') record = candidate;
      retryHistory = handoff?.retryHistory === true;
    }
  } catch { /* Ignore malformed or unavailable handoffs. */ }
  // Retain an unsaved result until history confirms it. The summary is shown once.
  retryDefeatHistory(runHistory, retryHistory ? record : null);
  try { sessionStorage.removeItem('tactics-guru:defeat-summary'); } catch { /* Storage is optional. */ }
  if (record) {
    const defeat = record;
    show('Dungeon defeat', () => {
      body.append(element('p', 'Your party has fallen. Here is how far you made it.'));
      const stats = element('dl'); stats.className = 'run-statistics';
      const rows: [string, string][] = [
        ['Deepest floor', String(defeat.deepestFloor ?? '—')],
        ['Floors cleared', String(defeat.floorsCleared ?? '—')],
        ['Battles won', String(defeat.battlesWon)],
        ['Enemies killed', defeat.stats ? `${defeat.stats.enemiesKilled}${defeat.stats.coverage === 'since-upgrade' ? ' (since upgrade)' : ''}` : 'Unavailable'],
        ['Moves taken', defeat.stats ? `${defeat.stats.movesTaken}${defeat.stats.coverage === 'since-upgrade' ? ' (since upgrade)' : ''}` : 'Unavailable'],
        ['Active playtime', defeat.stats ? `${Math.floor(defeat.stats.activeMs / 60000)} min${defeat.stats.timeCoverage === 'since-upgrade' ? ' (since upgrade)' : ''}` : 'Unavailable'],
      ];
      for (const [name,value] of rows) { const cell=element('div'),dt=element('dt',name),dd=element('dd',value);cell.append(dt,dd);stats.append(cell); }
      body.append(stats);
      const actions=element('div'); actions.className='run-records-actions';
      const newGame=element('button','New Game');newGame.type='button';newGame.onclick=()=>{invoker=buttons.get('new')!;actionsMenu.new();};
      const records=element('button','Hall of Records');records.type='button';records.onclick=()=>{invoker=buttons.get('records')!;actionsMenu.records();};
      actions.append(newGame,records);body.append(actions);
    });
  }
  const bestiaryId = /^#bestiary=([a-z][a-z0-9_]{0,47})$/.exec(location.hash)?.[1];
  if (accountCallback || (bestiaryId && !record)) {
    buttons.get('records')?.focus();
    showRecords(accountCallback ?? undefined, accountCallback ? undefined : bestiaryId);
    if (bestiaryId) history.replaceState(history.state, '', location.pathname + location.search);
  }
  for (const event of ['focus', 'pageshow', 'storage']) window.addEventListener(event, refresh);
  document.addEventListener('keydown', event => {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  });
}
