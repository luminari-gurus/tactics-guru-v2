import { AccountError, type PlayerAccount, type PlayerProfile } from '../accounts/playerAccount';
import type { RankedDungeonScore } from '../domain/rankedDungeon';
import {
  dungeonStandingsLimit, type DungeonStandings, type PersonalDungeonRecords, type RecentRankedFinish,
} from '../domain/rankedDungeonStandings';
import { setNotice } from './notice';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function scoreText(score: RankedDungeonScore) {
  const floors = score.floorsCleared;
  const battles = score.battlesWon;
  return `${floors.toLocaleString()} ${floors === 1 ? 'floor' : 'floors'} cleared · ${battles.toLocaleString()} ${battles === 1 ? 'battle' : 'battles'} won`;
}

function renderBoard(container: HTMLElement, board: DungeonStandings) {
  container.replaceChildren();
  if (!board.ruleset) return;
  container.append(element('p', `Ruleset ${board.ruleset.id}. Ranked by floors cleared, then battles won. Equal scores share a rank.`));
  if (!board.rows.length) return;
  const table = element('table');
  table.className = 'dungeon-standings-table';
  table.append(element('caption', `Top ${dungeonStandingsLimit} players`));
  const head = table.createTHead().insertRow();
  for (const name of ['Rank', 'Alias', 'Floors', 'Wins']) {
    const cell = element('th', name);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = table.createTBody();
  for (const standing of board.rows) {
    const row = body.insertRow();
    row.insertCell().textContent = standing.rank.toLocaleString();
    const name = element('th', standing.aliasTag ? `${standing.alias} #${standing.aliasTag}` : standing.alias);
    name.scope = 'row';
    row.append(name);
    for (const [label, value] of [['Floors', standing.floorsCleared], ['Wins', standing.battlesWon]] as const) {
      const cell = row.insertCell();
      // Shown beside the number when the columns stack.
      cell.dataset.label = label;
      cell.textContent = value.toLocaleString();
    }
  }
  container.append(table);
}

function finishText(finish: RecentRankedFinish) {
  switch (finish.status) {
    case 'pending': return 'Pending verification';
    case 'verified': return `Verified · ${scoreText(finish.score)}`;
    case 'disqualified': return `Disqualified · ${scoreText(finish.score)}`;
    case 'rejected':
      if (finish.reason === 'evidenceExpired') return 'Rejected · Replay evidence expired';
      if (finish.reason === 'attemptClosed') return 'Rejected · Attempt closed';
      return 'Rejected · Replay could not be accepted';
  }
}

function renderPersonal(container: HTMLElement, records: PersonalDungeonRecords) {
  container.replaceChildren(element('h4', 'Your rank on the current board'));
  if (records.best && records.ruleset) {
    container.append(element('p', `Rank ${records.best.rank.toLocaleString()} · ${scoreText(records.best)} · ${records.ruleset.id}`));
  } else {
    container.append(element('p', 'You have no eligible ranked finish on the current board.'));
  }
  container.append(element('h4', 'Your recent ranked finishes'));
  if (!records.recent.length) {
    container.append(element('p', 'No ranked finishes submitted yet.'));
    return;
  }
  const list = element('ul');
  list.className = 'run-records-list';
  for (const finish of records.recent) {
    const item = element('li');
    const date = new Date(finish.receivedAt);
    const time = element('time', date.toLocaleString());
    time.dateTime = date.toISOString();
    item.append(time, element('p', `${finish.alias ? finish.alias + ' · ' : ''}${finishText(finish)} · ${finish.rulesetId}`));
    list.append(item);
  }
  container.append(list);
}

export function mountDungeonStandings(
  container: HTMLElement, readBoard: (ruleset?: string) => Promise<DungeonStandings>, account?: PlayerAccount,
) {
  const addStatus = () => {
    const node = element('p');
    node.setAttribute('role', 'status');
    container.append(node);
    return node;
  };
  container.append(element('h3', 'Global dungeon standings'));
  const boardPicker = element('label', 'Ruleset ');
  const rulesetSelect = element('select');
  boardPicker.append(rulesetSelect);
  boardPicker.hidden = true;
  container.append(boardPicker);
  const publicStatus = addStatus();
  const publicRows = element('div');
  publicRows.className = 'dungeon-standings';
  container.append(publicRows, element('h3', 'Your ranked records'));
  const privateStatus = addStatus();
  const privateRows = element('div');
  const refreshButton = element('button', 'Refresh global records');
  refreshButton.type = 'button';
  container.append(privateRows, refreshButton);

  const subscriptions = new AbortController();
  let visible = false;
  let loading = false;
  let nextPublicRefresh = false;
  let profile: PlayerProfile | undefined;
  let personalRequest = 0;
  let boardTime: string | undefined;
  let selectedRuleset = '';
  let personalTime: string | undefined;

  const connected = () => !subscriptions.signal.aborted;
  async function refreshPublic(afterChange = false) {
    if (loading) {
      nextPublicRefresh ||= afterChange;
      return;
    }
    loading = true;
    const requested = selectedRuleset;
    setNotice(publicStatus, boardTime ? 'Refreshing standings…' : 'Loading global standings…');
    try {
      const board = await readBoard(requested || undefined);
      if (!connected() || requested !== selectedRuleset) return;
      const rulesets = board.rulesets ?? [];
      rulesetSelect.replaceChildren(new Option('Current board', ''), ...rulesets.map(id => new Option(id, id)));
      rulesetSelect.value = requested;
      boardPicker.hidden = rulesets.length < 2;
      boardTime = new Date().toLocaleTimeString();
      renderBoard(publicRows, board);
      publicStatus.textContent = board.ruleset
        ? board.rows.length ? '' : 'No verified ranked finishes yet.'
        : 'A global dungeon ruleset has yet to open.';
    } catch (error) {
      if (!connected() || requested !== selectedRuleset) return;
      if (error instanceof AccountError && error.code === 'publicLeaderboardClosed') {
        boardPicker.hidden = true;
        selectedRuleset = '';
        boardTime = undefined;
        publicRows.replaceChildren();
        publicStatus.textContent = 'Public standings are currently closed.';
      } else {
        setNotice(publicStatus, boardTime ? `Standings may be stale. Last updated at ${boardTime}. Refresh to retry.`
          : 'Global standings are unavailable. Refresh to retry.', true);
      }
    } finally {
      loading = false;
      if (nextPublicRefresh) {
        nextPublicRefresh = false;
        if (connected() && visible) void refreshPublic();
      }
    }
  }

  async function refreshPersonal() {
    if (!account || !profile) return;
    const request = ++personalRequest;
    const current = () => request === personalRequest && connected();
    setNotice(privateStatus, 'Loading your ranked records…');
    try {
      const records = await account.personalDungeonRecords(profile.id);
      if (!current()) return;
      renderPersonal(privateRows, records);
      personalTime = new Date().toLocaleTimeString();
      privateStatus.textContent = '';
    } catch (error) {
      if (!current()) return;
      if (error instanceof AccountError && error.code === 'sessionEnded') {
        updateProfile();
        return;
      }
      setNotice(privateStatus, personalTime ? `Your records may be stale. Last updated at ${personalTime}. Refresh to retry.`
        : 'Your ranked records are unavailable. Refresh to retry.', true);
    }
  }

  function updateProfile(next?: PlayerProfile) {
    const changed = profile?.id !== next?.id;
    const aliasChanged = profile?.alias !== next?.alias;
    profile = next;
    if (changed) {
      personalRequest++;
      personalTime = undefined;
      privateRows.replaceChildren();
    }
    if (!profile) setNotice(privateStatus, account ? 'Sign in to see your rank and recent finishes.' : 'Leaderboard sign-in is unavailable.');
    if (visible && profile && (changed || aliasChanged)) void refreshPersonal();
    if (visible && aliasChanged) void refreshPublic(true);
  }

  function refresh() {
    if (!visible) return;
    void refreshPublic();
    void refreshPersonal();
  }
  updateProfile();
  refreshButton.onclick = refresh;
  rulesetSelect.onchange = () => {
    selectedRuleset = rulesetSelect.value;
    boardTime = undefined;
    publicRows.replaceChildren();
    void refreshPublic(true);
  };
  window.addEventListener('online', refresh, { signal: subscriptions.signal });
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); }, { signal: subscriptions.signal });
  const clearOnPageHide = () => {
    // Do not leave a previous account's private records in a cached document.
    personalRequest++;
    personalTime = undefined;
    privateRows.replaceChildren();
  };
  window.addEventListener('pagehide', clearOnPageHide, { signal: subscriptions.signal });
  return {
    setVisible(value: boolean) {
      if (visible === value) return;
      visible = value;
      if (visible) refresh();
    },
    updateProfile,
    dispose: () => subscriptions.abort(),
  };
}
