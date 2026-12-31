import { expect, test, type Page } from './helpers/startupDiagnostics';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { dungeonBiome, HAZARD_ENCOUNTER_POLICY } from '../src/domain/dungeonEncounters';
import { acceptDungeonBattle, dungeonBattle, freshDungeon, DUNGEON_VICTORY_RECOVERY } from '../src/domain/dungeon';
import { previewMove, previewMovement } from '../src/domain/grid';
import { encodeDungeon } from '../src/domain/dungeonSaveEnvelope';
import { BattleSession } from '../src/app/BattleSession';
import { openDungeonWithStorage, expectDungeonResumed } from './helpers/dungeonTraversal';
import { checkedDungeon, walkWitness } from './helpers/dungeonFixtures';
import { installRailControls } from './helpers/forceRailControls';
import { battleTool, downloadCombatLog, playerDecision, readSession } from './helpers/battlePolicy';

test.beforeEach(async ({ context }) => { await installRailControls(context); });

const boardReport = async (page: Page) =>
  JSON.parse((await page.locator('#game').getAttribute('data-battle-report'))!);

/** Deterministic emulated-browser witness: a v10 hazard-biome dungeon saved
 * mid-battle at the first player turn whose active hero can cross a terrain
 * hazard cell. The application resumes exactly this accepted battle. */
function hazardDungeon(biome: 'quarry' | 'ember-wastes') {
  for (let seed = 0; seed < 1024; seed++) {
    if (dungeonBiome(seed, 1, HAZARD_ENCOUNTER_POLICY) !== biome) continue;
    const entered = walkWitness({ ...freshDungeon(`hazard-browser-${biome}`, seed, HAZARD_ENCOUNTER_POLICY, true), victoryRecovery: DUNGEON_VICTORY_RECOVERY });
    const built = dungeonBattle(entered);
    if (!built || !entered.activeBattle) continue;
    const battle = new BattleSession(built.catalog, entered.activeBattle!, entered.activeBattle!.seed, undefined, true, built.battlefield);
    for (let step = 0; step < 200 && battle.state.outcome === 'ongoing'; step++) {
      const actor = battle.state.initiative[battle.state.activeIndex];
      const unit = battle.state.units.find(candidate => candidate.id === actor)!;
      if (unit.side === 'player' && !unit.hasMoved && !unit.hasActed) {
        const reach = previewMovement(battle.state, actor, built.catalog);
        const destination=reach.ok && reach.cells.find(({ cell }) => {
          const preview = previewMove(battle.state, { type: 'move', unitId: actor, to: cell }, built.catalog);
          return preview.ok && (preview.hazardHits?.length ?? 0) > 0 &&
            preview.hazardHits!.reduce((total,hit)=>total+hit.damage,0)<unit.hp &&
            (biome!=='ember-wastes' || (preview.turnEndHazard && !preview.turnEndHazard.lethal));
        });
        if (destination) {
          const encoded = encodeDungeon(checkedDungeon(acceptDungeonBattle(entered, battle.state)));
          if (encoded.ok) return { text: encoded.text, seed, actor, destination:destination.cell };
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
    await expect(page.locator('#battle-board-caption')).toContainText('Jagged edge');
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
    await target.selectOption(`${witness.destination.x},${witness.destination.y}`);
    await expect(preview).toContainText('terrain hazard');
    if (biome==='ember-wastes') await expect(preview).toContainText('3 additional terrain hazard damage');
    await page.screenshot({ path: test.info().outputPath(`hazard-preview-${biome}.png`), fullPage: true });
    if (!isMobile) {
      const mono = await page.addStyleTag({content:'canvas { filter: grayscale(1); }'});
      await page.screenshot({path:test.info().outputPath(`hazard-grey-${biome}.png`)});
      await mono.evaluate(node => node.parentNode?.removeChild(node));
    }
    await expect(page.getByRole('button', { name: 'Confirm action', exact: true })).toBeEnabled();
    await activate('#battle-review');
    // The hazard warning gate requires an explicit hazardous-move confirmation.
    const confirm = page.getByRole('button', { name: 'Confirm hazardous move', exact: true });
    await expect(confirm).toBeVisible();
    if (biome==='ember-wastes') await expect(page.getByRole('dialog')).toContainText('3 additional terrain hazard damage');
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

    await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
    await battleTool(page,'#battle-log-open');
    await activate('#battle-log-open');
    const log=page.getByRole('dialog',{name:'Battle log',exact:true});
    await expect(log).toContainText('triggers terrain hazard at');
    const exported=await downloadCombatLog(page,button=>isMobile?button.tap():button.click());
    expect(exported.groups.flatMap(group=>group.entries)).toContainEqual(expect.objectContaining({
      type:'terrainHazardTriggered',result:{cell:triggered.cell,trigger:triggered.trigger,damage:triggered.damage},
    }));
    await activate('#log-close');
    if (biome==='ember-wastes') {
      await activate('#battle-next');
      const endTurn=page.getByRole('dialog',{name:'End Turn?',exact:true});
      await expect(endTurn).toContainText('3 terrain hazard damage');
      await activate('#battle-end-turn-cancel');
      await expect(endTurn).toBeHidden();
      expect((await readSession(page)).state).toEqual(after.state);
    }

    // A reload resumes the same accepted hazard battle without losing progress.
    await page.reload();
    await expectDungeonResumed(page);
    await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
    await expect.poll(async () => (await readSession(page)).state, { timeout: 30_000 }).toEqual(after.state);
    if (biome==='ember-wastes') {
      await activate('#battle-next');
      await expect(page.getByRole('dialog',{name:'End Turn?',exact:true})).toContainText('3 terrain hazard damage');
      await activate('#battle-end-turn-confirm');
      await expect.poll(async () => (await readSession(page)).events.some(event=>
        event.type==='terrainHazardTriggered' && event.trigger==='endOfTurn' && event.unitId===witness.actor),
        {timeout:30_000}).toBe(true);
    }
  });
}