import { CLASS_FEAT_XP_THRESHOLDS } from '../domain/classFeatProgression';
import { FloorCache } from '../domain/dungeon';
import { progressionLabel } from '../domain/progression';
import { shortItemBoundary } from '../domain/shortFeatJourney';
import type { FeatMode, WriteResult } from '../persistence/featPlaytestStore';
import { BattleDialogs } from '../ui/dialogs';
import { dungeonElement as el, renderDungeon } from '../ui/dungeon';
import { DungeonMap } from '../ui/dungeonMap';
import { mountRunItems } from '../ui/runItems';
import { featPlaytestBattle } from './featPlaytestBattle';
import { featPlaytestPicker, learnedPassives } from './featPlaytestPicker';
import { featPlaytestSession } from './featPlaytestSession';
import { runSaveContext } from './runContext';
import '../ui/theme/theme.css';
import '../style.css';
import '../ui/runFlow.css';
import '../ui/featPlaytest.css';

function button(label: string, action: () => void, id?: string) {
  const node = el('button', label);
  node.type = 'button';
  if (id) node.id = id;
  node.onclick = event => { if (event.detail < 2) action(); };
  return node;
}
function download(text: string, slot: string) {
  const node = el('a');
  node.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  node.download = 'tactics-guru-' + slot + '.json';
  node.click();
  setTimeout(() => URL.revokeObjectURL(node.href), 1000);
}

export async function startFeatPlaytest(mode: FeatMode, permission: 'start' | 'resume') {
  const session = featPlaytestSession(mode, permission);
  const root = el('main');
  root.className = 'terrain fog-ground';
  document.body.append(root);
  let live = true;
  let notice = '';
  let releaseItems: (() => void) | undefined;
  let redrawItems: (() => void) | undefined;
  const cache = new FloorCache();
  const dialogs = new BattleDialogs(() => battle.transition(), () => void review(), focus);
  const battle = featPlaytestBattle(session, dialogs, earned => {
    notice = earned ? 'Feat picks available' : '';
    render();
    focus();
  }, () => void review('Check your last saved turn before continuing.'));
  const picker = featPlaytestPicker(dialogs, session.game, choice => session.apply(choice), async () => {
    const before = session.game();
    await session.refresh();
    const state = session.game();
    if (!state || state.battle || state.ended || before && (state.id !== before.id || state.seed !== before.seed)) {
      dialogs.close();
      await review('The saved game changed. Review it before continuing.');
      throw Error('No current resting checkpoint');
    }
    notice = '';
    if ('view' in state) renderDungeonView();
    else redrawItems?.();
  });

  const map = new DungeonMap((command, invoker, warning) => {
    const move = () => void apply({ type: 'dungeon', action: { type: 'step', command } });
    if (!warning) return move();
    dialogs.showChoices(warning.title, warning.message, [
      { id: 'dungeon-confirm-encounter', label: 'Confirm', run: move },
      { id: 'dungeon-cancel-encounter', label: 'Cancel', run() {} },
    ], () => {}, { focusTitle: true, returnFocus: () => invoker });
  }, () => !live || session.busy || !!root.hidden || root.id !== 'dungeon-screen' || dialogs.open || document.hidden);

  function focus() { root.querySelector('h1')?.focus(); }
  function unmount() {
    releaseItems?.();
    releaseItems = redrawItems = undefined;
  }
  function toolbar() {
    const tools = el('div');
    tools.className = 'run-actions';
    tools.append(button('Review save', () => void review(), 'feat-review'));
    return tools;
  }
  const tools = el('div');
  function renderDungeonView() {
    const state = session.game();
    if (!state || !('view' in state)) return;
    root.id = 'dungeon-screen';

    renderDungeon(root, state.view, {
      // The renderer keeps unchanged Party cards mounted during movement.
      // Their handlers must read the current revision when opening the picker.
      get snapshot() {
        const latest = session.game();
        return latest && 'view' in latest ? latest.view : state.view;
      },
      explorationStatus: notice, lootStatus: '', ownsRanked: () => false,
      dispatch: command => apply({ type: 'dungeon', action: { type: 'item', command } }),
      passiveFeats: hero => learnedPassives(state, hero),
      describeProgression: hero => progressionLabel(hero, CLASS_FEAT_XP_THRESHOLDS),
    }, dialogs, { recover: () => void review() }, cache, map, tools, picker);
    root.dataset.boot = 'ready';
    map.fitPendingViewport();
  }
  function renderRunView() {
    const state = session.game();
    if (!state || !('snapshot' in state)) return;
    root.id = 'run-screen';
    const items = el('div'), actions = toolbar();
    if (state.save.phase === 'preparation')
      actions.prepend(button('Start encounter', () => void apply({ type: 'run', action: { type: 'begin' } }), 'run-start-encounter'));
    root.replaceChildren(items, actions);
    function latest() {
      const current = session.game();
      if (!current || !('snapshot' in current)) throw Error('No resting short run');
      return current;
    }
    releaseItems = mountRunItems(items, {
      context: runSaveContext,
      get snapshot() { return latest().snapshot; },
      get status() { return notice; },
      set onChange(handler: (() => void) | null) { redrawItems = handler ?? undefined; },
      boundary: () => shortItemBoundary(latest().snapshot.items),
      describeProgression: id => progressionLabel(latest().roster.find(hero => hero.heroId === id)!, CLASS_FEAT_XP_THRESHOLDS),
      dispatch: command => void apply({ type: 'run', action: { type: 'item', command } }),
    }, dialogs, picker);
  }
  function render() {
    if (!live) return;
    unmount();
    const state = session.game();
    if (!state || state.ended) return void review();
    root.hidden = !!state.battle;
    if (state.battle) {
      root.replaceChildren();
      void battle.play(state);
    } else if ('view' in state) renderDungeonView();
    else renderRunView();
  }
  async function publish(write: Promise<WriteResult>) {
    const priorFocus = root.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    root.inert = true;
    const result = await write;
    root.inert = false;
    priorFocus?.focus({ preventScroll: true });
    if (!live) return false;
    if (result !== 'committed') {
      await review(result === 'stale' ? 'The save changed. Review it again.' :
        result === 'uncertain' ? 'Save not confirmed. Check your progress before continuing.' :
        'Could not save. Your previous checkpoint is unchanged.');
      return false;
    }
    notice = '';
    render();
    return true;
  }
  function apply(action: Parameters<typeof session.apply>[0]) {
    if (session.busy || !live) return Promise.resolve(false);
    return publish(session.apply(action));
  }
  async function review(warning = '') {
    unmount();
    root.hidden = false;
    root.id = 'feat-review-screen';
    root.style.setProperty('--feat-wide', 'url("' + import.meta.env.BASE_URL + 'menu/doorway.webp")');
    root.style.setProperty('--feat-tall', 'url("' + import.meta.env.BASE_URL + 'menu/dawn.webp")');
    root.replaceChildren(el('p', 'Checking saved progress…'));
    await session.refresh();
    if (!live) return;
    const pair = session.review();
    async function resume() {
      if (!pair || session.busy) return;
      root.inert = true;
      await session.refresh();
      root.inert = false;
      const next = session.review();
      if (next?.status !== 'current' || next.primary !== pair.primary || next.backup !== pair.backup)
        return review('The save changed. Review it again.');
      notice = '';
      render();
      focus();
    }
    const title = el('h1', mode === 'short-run' ? 'Three-encounter run' : 'Dungeon');
    title.tabIndex = -1;
    const section = el('section');
    section.className = 'slab';
    section.append(el('p', 'Local feat playtest'), title);
    if (warning) {
      const alert = el('p', warning);
      alert.setAttribute('role', 'alert');
      section.append(alert);
    }
    if (!pair) {
      section.append(el('p', 'Save access is unavailable. Close the other tab or check browser storage.'),
        button('Check again', () => void review()));
    } else if (pair.status === 'empty') {
      if (permission === 'start') section.append(el('p', (mode === 'short-run'
        ? 'Survive both opening battles to choose a feat before the final encounter. '
        : 'Choose a feat every even level through level 10. ') +
        'This unranked game saves on this device. Confirmed picks are permanent.'),
        button('Start with feat choices', () => void publish(session.start()), 'feat-start'));
      else section.append(el('p', 'New starts are paused. There is no game to continue.'));
    } else if (!('state' in pair)) {
      section.append(el('p', 'These saves cannot be opened together in this playtest. Both slots are protected. Export them for review.'));
    } else {
      const { state } = pair;
      const label = 'view' in state ? 'Floor ' + state.view.depth : 'Encounter ' + (state.save.encounterIndex + 1);
      section.append(el('p', label + ' · ' + (state.ended ? state.battle?.state.outcome === 'playerWin' ? 'Victory' : 'Defeat'
        : state.battle ? 'Battle in progress' : 'Party at rest')));
      if (pair.status === 'recoverable') section.append(el('p', 'Only the backup remains. Restoring keeps the original backup.'),
        button('Restore backup', () => dialogs.showChoices('Restore saved game?', 'Copy this backup into the empty primary slot?', [
          { id: 'feat-confirm-restore', label: 'Restore', run: () => void publish(session.recover()) },
          { id: 'feat-cancel-restore', label: 'Cancel', run() {} },
        ], () => {}, { focusTitle: true }), 'feat-restore'));
      else if (!state.ended) section.append(button('Continue', () => void resume(), 'feat-continue'));
    }
    for (const slot of ['primary', 'backup'] as const) {
      const text = pair?.[slot];
      if (typeof text === 'string') section.append(button('Export ' + slot, () => download(text, slot)));
    }
    const link = el('a', 'Main menu');
    link.className = 'run-entry-link';
    link.href = import.meta.env.BASE_URL;
    section.append(link);
    root.replaceChildren(section);
    focus();
  }
  window.addEventListener('pagehide', () => {
    live = false;
    session.dispose();
    unmount();
    map.dispose();
    battle.dispose();
    dialogs.dispose();
  }, { once: true });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  await review();
}
