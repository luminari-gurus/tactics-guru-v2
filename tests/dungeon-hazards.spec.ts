import { expect, test, type Page } from './helpers/startupDiagnostics';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { dungeonBiome, HAZARD_ENCOUNTER_POLICY } from '../src/domain/dungeonEncounters';
import { acceptDungeonBattle, dungeonBattle, freshLocalDungeon } from '../src/domain/dungeon';
import { previewMove, previewMovement } from '../src/domain/grid';
import { encodeDungeon } from '../src/domain/dungeonSaveEnvelope';
import { BattleSession } from '../src/app/BattleSession';
import { openDungeonWithStorage, expectDungeonResumed } from './helpers/dungeonTraversal';
import { checkedDungeon, walkWitness } from './helpers/dungeonFixtures';
import { installRailControls } from './helpers/forceRailControls';
import { playerDecision, readSession } from './helpers/battlePolicy';

test.beforeEach(async ({ context }) => { await installRailControls(context); });

const boardReport = async (page: Page) =>
  JSON.parse((await page.locator('#game').getAttribute('data-battle-report'))!);

/** Deterministic emulated-browser witness: a v10 hazard-biome dungeon saved
 * mid-battle at the first player turn whose active hero can cross a terrain
 * hazard cell. The application resumes exactly this accepted battle. */
function hazardDungeon(biome: 'quarry' | 'ember-wastes') {
  for (let seed = 0; seed < 1024; seed++) {
    if (dungeonBiome(seed, 1, HAZARD_ENCOUNTER_POLICY) !== biome) continue;
    const entered = walkWitness(freshLocalDungeon(`hazard-browser-${biome}`, seed));
    const built = dungeonBattle(entered);
    if (!built || !entered.activeBattle) continue;
    const battle = new BattleSession(built.catalog, entered.activeBattle!, entered.activeBattle!.seed, undefined, true, built.battlefield);
    for (let step = 0; step < 200 && battle.state.outcome === 'ongoing'; step++) {
      const actor = battle.state.initiative[battle.state.activeIndex];
      const unit = battle.state.units.find(candidate => candidate.id === actor)!;
      if (unit.side === 'player' && !unit.hasMoved && !unit.hasActed) {
        const reach = previewMovement(battle.state, actor, built.catalog);
        if (reach.ok && reach.cells.some(({ cell }) => {
          const preview = previewMove(battle.state, { type: 'move', unitId: actor, to: cell }, built.catalog);
          return preview.ok && (preview.hazardHits?.length ?? 0) > 0;
        })) {
          const encoded = encodeDungeon(checkedDungeon(acceptDungeonBattle(entered, battle.state)));
          if (encoded.ok) return { text: encoded.text, seed, actor };
        }
      }
      if (battle.phase === 'enemy') {
        const presentation = battle.nextEnemy();
        if (!presentation) throw Error(`${biome} enemy turn stalled`);
        battle.finishPresentation(presentation.token);
        continue;
      }
      const command = playerDecision(battle.state, built.catalog);
      if (!battle.prepare(command).ok) throw Error(`${biome} player decision rejected`);
      const presentation = battle.confirm();
      if (!presentation) throw Error(`${biome} player turn stalled`);
      battle.finishPresentation(presentation.token);
    }
  }
  throw Error(`No ${biome} hazard move witness`);
}

for (const [biome, hazardTerrain] of [['quarry', 'spikes'], ['ember-wastes', 'lava_flow']] as const) {
  test(`hazard journey: ${biome} v10 encounter warns before a hazard path, deals terrain damage and resumes after reload`, async ({ page, isMobile }) => {
    test.setTimeout(120_000);
    const witness = hazardDungeon(biome);
    await openDungeonWithStorage(page, { [DUNGEON_KEYS.primary]: witness.text });
    await expectDungeonResumed(page);
    await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
    const before = (await readSession(page)).state;
    expect(before.initiative[before.activeIndex]).toBe(witness.actor);

    // The hazard battlefield renders its terrain hazard cells on the board.
    await expect.poll(async () => (await page.locator('#game').getAttribute('data-battle-report')) !== null, { timeout: 60_000 }).toBe(true);
    const report = await boardReport(page);
    expect(report.tiles.some((tile: { terrain: string }) => tile.terrain === hazardTerrain)).toBe(true);

    const activate = async (selector: string) => {
      const control = page.locator(selector);
      if (isMobile) await control.tap(); else await control.click();
    };
    // Through the real move planner, find a destination whose route crosses a
    // terrain hazard cell and verify the expected-damage warning appears.
    await activate('[data-action="move"]');
    const target = page.locator('#battle-target');
    const preview = page.locator('#battle-preview');
    const options = (await target.locator('option').evaluateAll(nodes =>
      nodes.map(node => (node as HTMLOptionElement).value).filter(value => value !== '')));
    let hazardDestination: string | undefined;
    for (const value of options) {
      await target.selectOption(value);
      if ((await preview.textContent())?.includes('terrain hazard')) { hazardDestination = value; break; }
    }
    expect(hazardDestination, `${biome} move planner offers no hazard-crossing route`).toBeTruthy();
    await page.screenshot({ path: test.info().outputPath(`hazard-preview-${biome}.png`), fullPage: true });
    await expect(page.getByRole('button', { name: 'Confirm action', exact: true })).toBeEnabled();
    await activate('#battle-review');
    // The hazard warning gate requires an explicit hazardous-move confirmation.
    const confirm = page.getByRole('button', { name: 'Confirm hazardous move', exact: true });
    await expect(confirm).toBeVisible();
    await activate('#battle-friendly-confirm');

    // The accepted move triggers real terrain hazard damage on the mover.
    await expect.poll(async () => {
      const session = await readSession(page);
      return session.events.some(event => event.type === 'terrainHazardTriggered');
    }, { timeout: 30_000 }).toBe(true);
    const after = await readSession(page);
    const triggered = after.events.find(event => event.type === 'terrainHazardTriggered')!;
    const mover = after.state.units.find(unit => unit.id === triggered.unitId)!;
    expect(mover.hp).toBeLessThan(before.units.find(unit => unit.id === triggered.unitId)!.hp);

    // A reload resumes the same accepted hazard battle without losing progress.
    await page.reload();
    await expectDungeonResumed(page);
    await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
    await expect.poll(async () => (await readSession(page)).state, { timeout: 30_000 }).toEqual(after.state);
  });
}