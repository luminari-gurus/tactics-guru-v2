import { reachIssuedFighterTurn } from '../../helpers/issuedDungeonCombat';
import '../../../src/style.css';
import { DungeonSession } from '../../../src/app/DungeonSession';
import { issuedDungeonFeatPicker } from '../../../src/app/issuedDungeonFeatPicker';
import { dungeonContent } from '../../../src/content/dungeon';
import { hashJson } from '../../../src/domain/contentIdentity';
import { FloorCache, freshDungeon } from '../../../src/domain/dungeon';
import { awardHero } from '../../../src/domain/progression';
import { issuedRankedDungeonFeats, rankedDungeonFeatsL10 } from '../../../src/domain/rankedDungeonFeatPolicy';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../../src/persistence/dungeonStorage';
import { RankedDungeonCapture } from '../../../src/persistence/rankedDungeonCapture';
import { BattleDialogs } from '../../../src/ui/dialogs';
import { renderDungeon } from '../../../src/ui/dungeon';
import { DungeonMap } from '../../../src/ui/dungeonMap';

const playerId = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const fresh = freshDungeon(runId, 64, rankedDungeonFeatsL10.encounterPolicy, true);
const saves = createDungeonStorage();
if (localStorage.getItem(DUNGEON_KEYS.primary) === null) {
  const now = Date.now();
  const admission = { playerId, runId, seed: fresh.seed, status: 'open', createdAt: now - 2000,
    rulesetId: rankedDungeonFeatsL10.id,
    ruleset: { ...rankedDungeonFeatsL10, opensAt: now - 3000, closesAt: now - 1000, finishBy: now + 120_000 } };
  const state = { ...fresh, party: fresh.party.map(hero => hero.heroId === 'fighter' ? { ...awardHero(hero, 60, dungeonContent.catalog), hp: 12 } : hero) };
  if (!saves.save(state).ok) throw Error('fixture save failed');
  localStorage.setItem(`synthetic:ranked:v1:${playerId}:${runId}`, JSON.stringify({
    admission, head: { digest: hashJson(state), through: 0 }, chunks: [],
  }));
}
const ranked = new RankedDungeonCapture({ rankedOwner: playerId, rankedNamespace: 'synthetic', canConnect: false,
  async retireRankedDungeon() {}, async rankedDungeonFinish() { throw Error('No settlement'); } });
ranked.admitIssuedFeatsTestOnly(issuedRankedDungeonFeats);
const session = new DungeonSession(fresh, saves, null, undefined, serializeBrowserDungeonWrite, ranked);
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
  const button = document.createElement('button');
  button.textContent = 'Continue to combat';
  document.querySelector('#fixture-control')!.append(button);
  button.onclick = () => {
    const turn = reachIssuedFighterTurn(session);
    if (!turn) throw Error('Cannot reach Fighter turn');
    const { combat, command } = turn;
    const before = combat.active.hp;
    button.textContent = 'Use Second Wind';
    button.onclick = () => {
      if (!combat.act(command)) throw Error('Second Wind rejected');
      const after = combat.active.hp;
      if (after <= before || !combat.active.secondWindUsed || hashJson(combat.replay()) !== hashJson(combat.state))
        throw Error('Replay mismatch');
      button.disabled = true;
      button.textContent = `Fighter HP ${before} → ${after} · Replay matched`;
    };
  };
}
