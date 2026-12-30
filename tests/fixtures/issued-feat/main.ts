import { partyElite } from '../../helpers/issuedPartyElite';
import { dungeonProgressStats } from '../../../src/domain/runStats';
import { mageElite } from '../../helpers/issuedMage';
import { rangerElite } from '../../helpers/issuedRanger';
import { enroll, fixtureAccount, runId, secondRunId, startIssued } from '../../helpers/issuedDungeonStart';
import opening from '../replays/ranked-dungeon-v2-vault.json';
import { PlayerAccount } from '../../../src/accounts/playerAccount';
import { issuedFeatAction } from '../../../src/domain/classFeatL10PlaytestProjection';
import { dungeonContent } from '../../../src/content/dungeon';
import { progressHero, progressionLabel, type ProgressHero } from '../../../src/domain/progression';
import { issuedFinishOutbox, replayIssuedFeatJournal } from '../../../src/persistence/issuedFeatJournal';
import { openIssuedDungeonCombat } from '../../../src/app/issuedDungeonCombat';
import type { Command } from '../../../src/domain/types';
import '../../../src/ui/theme/theme.css';
import '../../../src/style.css';
import { DungeonSession } from '../../../src/app/DungeonSession';
import { issuedDungeonFeatPicker } from '../../../src/app/issuedDungeonFeatPicker';
import { FloorCache, freshDungeon } from '../../../src/domain/dungeon';
import { issuedRankedDungeonFeats, rankedDungeonFeatsL10 } from '../../../src/domain/rankedDungeonFeatPolicy';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../../src/persistence/dungeonStorage';
import { RankedDungeonCapture } from '../../../src/persistence/rankedDungeonCapture';
import { BattleDialogs } from '../../../src/ui/dialogs';
import { renderDungeon } from '../../../src/ui/dungeon';
import { DungeonMap } from '../../../src/ui/dungeonMap';

const fresh = freshDungeon(runId, opening.seed, rankedDungeonFeatsL10.encounterPolicy, true);
const saves = createDungeonStorage();
const controls = document.querySelector('#fixture-control')!;
if (localStorage.getItem(DUNGEON_KEYS.primary) === null) {
  const issued = startIssued(localStorage, opening.seed, Date.now());
  if (!issued) throw Error('Fixture enrollment unavailable');
  const play = document.createElement('button');
  play.textContent = 'Play opening replay';
  controls.append(play);
  await new Promise<void>(resolve => { play.onclick = () => resolve(); });
  play.remove();
  await issued.play(opening);
}
// Only the settlement witness supplies this in-process Playwright binding.
declare function fixtureRequest(path: string, method: string, body?: string): Promise<unknown>;
const settle = typeof fixtureRequest === 'function';
const ranked = new RankedDungeonCapture({ ...fixtureAccount, canConnect: settle });
if (settle) ranked.connectIssuedFinishTestOnly(issuedFinishOutbox,
  PlayerAccount.prototype.rankedDungeonFinish.bind({ request: fixtureRequest }));
ranked.admitIssuedFeatsTestOnly(issuedRankedDungeonFeats, replayIssuedFeatJournal);
class IssuedSession extends DungeonSession {
  override describeProgression(hero: ProgressHero) {
    const learned = [...progressHero(hero.heroId, 0, hero.hp, dungeonContent.catalog).learned];
    for (const id of this.issuedCandidates) {
      const action = issuedFeatAction(id);
      if (action?.owners.includes(hero.heroId)) learned.push(action.id);
    }
    return progressionLabel({ ...hero, learned });
  }
}
const session = new IssuedSession(fresh, saves, null, undefined, serializeBrowserDungeonWrite, ranked);
if (!session.continue(session.inspect())) throw Error('fixture Continue failed');
const dialogs = new BattleDialogs(() => {}, () => {});
const picker = issuedDungeonFeatPicker(session, dialogs);
const cache = new FloorCache(), map = new DungeonMap(() => {}, () => true, false);
const tools = document.createElement('div');
function render() {
  renderDungeon(document.querySelector('main')!, session.snapshot, session, dialogs, { inspectOnly: true }, cache, map, tools, picker);
}
session.onChange = render;
render();

if (session.issuedFeatReview?.pick) {
  const another = document.createElement('button');
  another.textContent = 'New issued run';
  another.disabled = !enroll(secondRunId, opening.seed, Date.now());
  controls.append(another);
  const button = document.createElement('button');
  button.textContent = 'Continue to combat';
  controls.append(button);
  button.onclick = async () => {
    const [,, pickup,, path, elite, loot, normalPath] = opening.inputs;
    const afterElite = dungeonProgressStats(session.snapshot).battlesWon === 2;
    const steps = afterElite ? [...loot.cells!, ...normalPath.cells!] : [...pickup.cells!, ...path.cells!];
    const combat = openIssuedDungeonCombat(session, steps);
    if (!combat) throw Error('Cannot enter encounter');
    const settleDefeat = async () => {
      button.disabled = true;
      while (combat.state.outcome === 'ongoing' && combat.state.commandCount < 500) {
        if (!combat.act(combat.active.side === 'enemy' ? undefined : { type: 'endTurn', unitId: combat.active.id }))
          throw Error('Turn stalled');
      }
      if (combat.state.outcome !== 'playerLoss' || await combat.finish() !== 'saved') throw Error('Defeat save failed');
      const terminal = localStorage.getItem(DUNGEON_KEYS.primary);
      await ranked.flushFinishes();
      button.textContent = 'Check result';
      button.disabled = false;
      button.onclick = async () => {
        button.disabled = true;
        await ranked.flushFinishes();
        await ranked.flushFinishes();
        if (!terminal || terminal !== localStorage.getItem(DUNGEON_KEYS.primary)) throw Error('Settlement changed rewards');
        button.textContent = ranked.finishStatuses()[0]?.finish.status ?? 'Missing receipt';
      };
    };
    if (afterElite) return settleDefeat();
    const advance = (command: Command) => {
      while (combat.active.side === 'enemy') if (!combat.act()) throw Error('Enemy stalled');
      if (!combat.act(command)) throw Error('Elite decision rejected');
    };
    if (session.issuedCandidates.length === 3) {
      partyElite.forEach(advance);
      button.disabled = true;
      if (combat.state.outcome !== 'playerWin' || await combat.finish() !== 'saved')
        throw Error('Party victory failed');
      button.textContent = 'Party victory saved';
      return;
    }
    const candidate = session.issuedFeatReview?.pick?.candidateId;
    const mage = candidate === 'class-feat:mage:frost-snare';
    const ranger = candidate === 'class-feat:ranger:mark-target';
    const decisions = mage ? mageElite : ranger ? rangerElite : elite.decisions! as Command[];
    const ability = mage ? 'ability:frost_snare' : ranger ? 'ability:mark_target' : 'ability:second_wind';
    const index = decisions.findIndex(d => d.type === 'useAbility' && d.abilityId === ability);
    if (index < 0) throw Error('Missing issued action');
    decisions.slice(0, index).forEach(advance);
    const before = combat.active.hp;
    button.textContent = mage ? 'Use Frost Snare' : ranger ? 'Use Mark Target' : 'Use Second Wind';
    button.onclick = async () => {
      advance(decisions[index]);
      const after = combat.active.hp;
      if (mage) {
        if (!combat.state.units.some(unit => unit.movementBlock?.sourceId === 3 && unit.movementBlock.abilityId === ability))
          throw Error('Frost Snare did not block movement');
      } else if (ranger) {
        if (!combat.state.units.some(unit => unit.markedBy === combat.active.id)) throw Error('Mark Target did not mark');
      } else if (after <= before || !combat.active.secondWindUsed) throw Error('Second Wind did not heal');
      if (settle) {
        await settleDefeat();
        return;
      }
      decisions.slice(index + 1).forEach(advance);
      if (combat.state.outcome !== 'playerWin' || await combat.finish() !== 'saved')
        throw Error('Elite replay mismatch');
      button.disabled = true;
      button.textContent = mage ? 'Target snared · Replay matched' :
        ranger ? 'Target marked · Replay matched' : `Fighter HP ${before} → ${after} · Replay matched`;
    };
  };
}
