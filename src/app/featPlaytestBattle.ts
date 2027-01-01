import type { BattleDialogs } from '../ui/dialogs';
import { mountBattleLayout } from '../ui/battleLayout';
import { audioEnabled } from '../ui/audioPreferences';
import type { RunBattleHost } from '../phaser/BattleScene';
import type { LocalGame } from './featPlaytestPicker';
import type { featPlaytestSession } from './featPlaytestSession';
import { gainedPick } from './featPlaytestSession';
import { BattleSession } from './BattleSession';

/** The scene acknowledges presentation independently of persistence. Publish
 * the next resting view only after every accepted command has been checked. */
export function featPlaytestBattle(session: ReturnType<typeof featPlaytestSession>, dialogs: BattleDialogs,
  finish: (earned: boolean) => void, recover: (warning?: string) => void) {
  const shell = document.querySelector<HTMLElement>('#battle-shell')!;
  const game = document.querySelector<HTMLElement>('#game')!;
  const status = document.querySelector<HTMLElement>('#fit-status')!;
  const restart = document.querySelector<HTMLButtonElement>('#fit-restart')!;
  const save = document.querySelector<HTMLElement>('#battle-persistence')!;
  let engine: ReturnType<typeof import('../phaser/start').createGame> | undefined;
  let host: RunBattleHost | undefined;
  let writes = Promise.resolve();
  let live = true;
  mountBattleLayout();
  function stop() {
    host?.session.dispose();
    host = undefined;
    engine?.scene.stop('battle');
    engine?.pause();
    shell.hidden = true;
    game.style.visibility = 'hidden';
    game.dataset.ready = 'false';
    restart.disabled = true;
  }
  stop();
  const review = () => {
    if (!live || !host || dialogs.open || restart.disabled || host.session.state.outcome !== 'ongoing') return;
    restart.disabled = true;
    const owner = host;
    const drain = async () => {
      let tail;
      do {
        tail = writes;
        await tail;
      } while (tail !== writes);
      // A terminal command accepted during the flush belongs to ended().
      // Let its presentation return to Party with the earned notice.
      if (live && host === owner && owner.session.state.outcome === 'ongoing') { stop(); recover(); }
    };
    void drain();
  };
  restart.textContent = 'Review save';
  restart.addEventListener('click', review);

  async function play(source: LocalGame) {
    const active = source.battle;
    if (!active || source.ended) return;
    let earned = false;
    let failed = false;
    const fail = () => {
      if (!live || failed || host?.session !== battle) return;
      failed = true;
      stop();
      recover('Check your last saved turn before continuing.');
    };
    const { state, catalog } = active;
    const battle = new BattleSession(catalog, state, state.seed, () => {
      const command = (battle.replay ?? battle.continuation)?.commands.at(-1);
      if (!command) return fail();
      if (battle.state.outcome !== 'ongoing') restart.disabled = true;
      save.textContent = 'Saving…';
      // An earlier publication is only a prefix while the player or AI
      // has accepted another command. Only the tail can acknowledge a save.
      const published = writes.then(async () => {
        if (failed || !live) return;
        const before = session.game();
        if (!before?.battle || await session.apply({ type: 'turn', command }) !== 'committed') return fail();
        const after = session.game();
        if (!after) return fail();
        earned = !!gainedPick(before, after);
        if (writes === published && host?.session === battle) save.textContent = 'Saved on this device';
      }).catch(fail);
      writes = published;
    }, active.commands.length === 0, active.battlefield);
    battle.progression = 'view' in source ? source.view.party : source.roster;
    host = { session: battle, catalog, dialogs, sound: { enabled: audioEnabled('sfx') },
      restart: review, modalTransition: () => {}, ended() {
        void writes.then(() => {
          if (!live || failed || host?.session !== battle) return;
          stop();
          finish(earned);
        });
      } };
    shell.hidden = false;
    game.style.visibility = 'visible';
    status.textContent = 'Loading encounter';
    save.hidden = false;
    save.textContent = 'Saved on this device';
    document.querySelector<HTMLElement>('#battle-controls')!.hidden = false;
    document.querySelector<HTMLElement>('#battle-heading h1')!.textContent = 'view' in source
      ? 'Dungeon · Floor ' + source.view.depth : 'Encounter ' + (source.save.encounterIndex + 1) + ' of 3';
    try {
      const [runtime, { BattleScene }] = await Promise.all([import('../phaser/start'), import('../phaser/BattleScene')]);
      if (!live || host?.session !== battle) return;
      const current = engine ??= runtime.createGame([], true);
      runtime.whenGameReady(current, () => {
        if (!live || host?.session !== battle) return;
        current.resume();
        current.scene.remove('battle');
        current.scene.add('battle', new BattleScene(value => {
          if (!live || host?.session !== battle) return;
          restart.disabled = value !== 'ready' || battle.state.outcome !== 'ongoing';
          game.dataset.ready = String(value === 'ready');
          status.textContent = value === 'ready' ? 'Battle ready' : 'Loading encounter';
        }, fail, host), true);
      });
    } catch { fail(); }
  }
  return { play, transition: () => host?.modalTransition(), dispose() {
    live = false;
    restart.removeEventListener('click', review);
    stop();
    engine?.destroy(true);
  } };
}
