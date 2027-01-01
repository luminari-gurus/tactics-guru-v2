import { rankedShopJourney } from './helpers/shopJourney';
import opening from './fixtures/replays/ranked-dungeon-v2-vault.json' with { type: 'json' };
import { journalKey, playerId, runId } from './helpers/issuedDungeonStart';
import { endTurn, playCommand, readSession } from './helpers/battlePolicy';
import { ordinaryJournalKey, withOrdinaryRankedQueue } from './helpers/ordinaryRankedQueue';
import { rankedDungeonFeatPolicy, rankedDungeonFeatsL10 } from '../src/domain/rankedDungeonFeatPolicy';
import { replayFirstRankedVictory } from '../src/domain/rankedDungeonReplay';
import type { Command } from '../src/domain/types';
import { decodeDungeon } from '../src/domain/dungeonSaveEnvelope';
import { dungeonProgressStats } from '../src/domain/runStats';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import type { RankedDungeonInput } from '../src/domain/rankedDungeonAdmission';
import { withIssuedQueue } from './helpers/issuedQueue';
import type { Locator, Page } from '@playwright/test';
import { railTest as test, expect } from './helpers/dungeonEntropy';
import { atEncounter } from './helpers/dungeonFixtures';
import { dungeonSnapshot, expectDungeonResumed, expectSameProgress, walkDungeon, collectDungeonEncounterLoot, openSavedDungeon, DUNGEON_OUTCOME_TIMEOUT_MS } from './helpers/dungeonTraversal';
import { freshDungeon, startDungeonBattle, dungeonBattle } from '../src/domain/dungeon';
import { productionFeatBoard, rankedDungeonV2 } from '../src/domain/rankedDungeonVersions';
import { BattleSession } from '../src/app/BattleSession';
import { hashJson } from '../src/domain/contentIdentity';

test('synthetic delayed ranked finish keeps owner-scoped messages truthful', async ({ page }) => {
  await page.goto('/tests/fixtures/ranked-finish/');
  const defeat = page.locator('#defeat');
  const hall = page.locator('#hall');
  for (const view of [defeat, hall]) {
    await expect(view).toContainText('Ranked finish pending upload.');
    await expect(view).not.toContainText('Sign in');
  }
  expect(await page.evaluate(() => (window as any).fixture.requests)).toHaveLength(1);
  await page.evaluate(() => (window as any).fixture.setOwner('cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee'));
  await expect(hall).toBeHidden();
  await expect(defeat).toBeEmpty();
  await page.evaluate(() => (window as any).fixture.reply('pending'));
  await page.evaluate(() => { (window as any).fixture.setOwner('bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'); (window as any).fixture.flush(); });
  await expect.poll(() => page.evaluate(() => (window as any).fixture.requests.length)).toBe(2);
  expect(await page.evaluate(() => (window as any).fixture.requests[1])).toMatchObject({ owner: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', replay: expect.any(String) });
  expect(await page.evaluate(() => (window as any).fixture.requests[1].replay)).toBeTruthy();
  await page.evaluate(() => (window as any).fixture.reply('pending'));
  for (const view of [defeat, hall]) await expect(view).toContainText('Ranked finish pending verification.');
  await page.evaluate(() => (window as any).fixture.setOwner(undefined));
  await expect(defeat).toBeEmpty();
  await expect(hall).toBeHidden();
  await page.evaluate(() => (window as any).fixture.setOwner('cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee'));
  await page.evaluate(() => (window as any).fixture.flush());
  await expect(hall).toBeHidden();
  expect(await page.evaluate(() => (window as any).fixture.requests)).toHaveLength(2);
  await page.evaluate(() => { (window as any).fixture.setOwner('bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'); (window as any).fixture.flush(); });
  await expect.poll(() => page.evaluate(() => (window as any).fixture.requests.length)).toBe(3);
  expect(await page.evaluate(() => (window as any).fixture.requests[2])).toEqual({ owner: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', replay: undefined });
  await page.evaluate(() => (window as any).fixture.reply('verified'));
  for (const view of [defeat, hall]) await expect(view).toContainText('Ranked finish verified.');
});

test('ranked defeat screen updates automatically and Hall Global retains verified receipt', async ({ page, baseURL, isMobile }) => {
  test.setTimeout(120_000);
  const owner = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const now = Date.now();
  const admission = { playerId: owner, runId, seed: 1, status: 'open',
    createdAt: now, rulesetId: rankedDungeonV2.id,
    ruleset: { ...rankedDungeonV2, opensAt: now - 1000, closesAt: now + 60_000, finishBy: now + 120_000 } };
  const made = startDungeonBattle(atEncounter(freshDungeon(runId, 1, rankedDungeonV2.encounterPolicy, true)));
  if (!made.ok) throw Error(made.reason);
  const entry = made.state, built = dungeonBattle(entry)!;
  const battle = new BattleSession(built.catalog, entry.activeBattle!, entry.activeBattle!.seed, undefined, true, built.battlefield);
  let before = battle.state;
  for (let i = 0; i < 400 && battle.state.outcome === 'ongoing'; i++) {
    before = battle.state;
    const step = battle.phase === 'enemy' ? battle.nextEnemy()
      : (battle.prepare({ type: 'endTurn', unitId: battle.active.id }), battle.confirm());
    if (!step) throw Error('defeat fixture stalled');
    battle.finishPresentation(step.token);
  }
  expect(battle.state.outcome).toBe('playerLoss');
  const state = { ...entry, activeBattle: before };
  const digest = hashJson(state.stats ? { ...state, stats: { ...state.stats, activeMs: 0 } } : state);
  const namespace = 'tactics-guru:account:https://auth.example.com:/:https://api.example.com:session';
  const journalKey = namespace + ':ranked:v1:' + owner + ':' + runId;
  const requests: { method: string; authorization?: string; body?: string | null }[] = [];
  let releaseUpload!: () => void;
  const uploadGate = new Promise<void>(resolve => { releaseUpload = resolve; });
  let verified = false;
  const ruleset = { id: rankedDungeonV2.id, scoringVersion: rankedDungeonV2.scoringVersion };
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === new URL(baseURL!).origin) return route.continue();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    const reply = (json: unknown) => route.fulfill({ status: 200, headers, json });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.origin !== 'https://api.example.com') return route.abort();
    if (url.pathname === '/leaderboard/account/session' || url.pathname === '/leaderboard/account/profile')
      return reply({ id: owner, alias: 'QA fixture' });
    if (url.pathname === '/leaderboard/standings') return reply({ ruleset, rows: [] });
    if (url.pathname === '/leaderboard/account/records') return reply({ ruleset, best: null, recent: verified ? [{ runId, alias: 'QA fixture', rulesetId: ruleset.id, receivedAt: now, status: 'verified', score: { floorsCleared: 0, battlesWon: 0 } }] : [] });
    if (url.pathname === '/leaderboard/account/attempts/' + runId + '/finish') {
      requests.push({ method: request.method(), authorization: request.headers().authorization, body: request.postData() });
      if (request.method() === 'POST') { await uploadGate; return reply({ runId, status: 'pending' }); }
      return reply({ runId, status: verified ? 'verified' : 'pending' });
    }
    return route.abort();
  });
  // Seed a valid terminal combat boundary and its matching journal; preceding turns
  // are domain-generated, not a claim of full replay verification by the mock API.
  await page.addInitScript(({ namespace, journalKey, journal, owner }) => {
    if (sessionStorage.getItem('test:ranked-finish-seeded')) return;
    localStorage.setItem(namespace, JSON.stringify({ token: 'fixture.session.token', owner, expiresAt: Date.now() + 600_000 }));
    localStorage.setItem(journalKey, journal);
    sessionStorage.setItem('test:ranked-finish-seeded', '1');
  }, { namespace, journalKey, journal: JSON.stringify({ admission, head: { digest, through: 0 }, chunks: [] }), owner });
  // Use the existing save fixture and real defeat route, without playing a live ranked run.
  try {
    await openSavedDungeon(page, state);
    const defeat = page.locator('#dungeon-screen');
    await expect(defeat.getByRole('heading', { name: 'Dungeon defeat', exact: true })).toBeVisible({ timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
    await expect(defeat.getByText('Ranked finish pending upload.', { exact: true })).toBeVisible();
    await expect(defeat).not.toContainText('Sign in with the same account');
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]).toMatchObject({ method: 'POST', authorization: 'Bearer fixture.session.token' });
    expect(JSON.parse(requests[0].body!).rulesetId).toBe(rankedDungeonV2.id);
    releaseUpload();
    await expect(defeat.getByText('Ranked finish pending verification.', { exact: true })).toBeVisible();
    verified = true;
    await expect(defeat.getByText('Ranked finish verified.', { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(requests.some(request => request.method === 'GET' && request.authorization === 'Bearer fixture.session.token')).toBe(true);
    const activate = (button: Locator) => isMobile ? button.tap() : button.click();
    await activate(defeat.getByRole('button', { name: 'Continue', exact: true }));
    const summary = page.getByRole('dialog', { name: 'Dungeon defeat', exact: true });
    await activate(summary.getByRole('button', { name: 'Hall of Records', exact: true }));
    const hall = page.getByRole('dialog', { name: 'Hall of Records', exact: true });
    await activate(hall.getByRole('tab', { name: 'Global', exact: true }));
    await expect(hall.getByRole('tabpanel', { name: 'Global', exact: true }).getByText('QA fixture · Verified · 0 floors cleared · 0 battles won · ranked-dungeon-v2', { exact: true })).toBeVisible();
    await activate(hall.getByRole('tab', { name: 'Local', exact: true }));
    await expect(hall.getByRole('tabpanel', { name: 'Local', exact: true }).getByRole('status', { name: 'Ranked dungeon finishes' })).toContainText('Ranked finish verified.');
  } finally { releaseUpload(); }
});

for (const [hero, feat, result] of [
  ['Fighter', 'Second Wind', /Fighter HP \d+ → \d+ · Replay matched/],
  ['Mage', 'Frost Snare', /Target snared · Replay matched/],
  ['Ranger', 'Mark Target', /Target marked · Replay matched/],
] as const) {
  test(`issued ${hero} pick survives Dungeon Continue after enrollment closes`, async ({ page, isMobile }) => {
    const { journal, zero, chosen } = await useFeat(page, isMobile, hero, feat);
    await expect(page.getByRole('button', { name: result })).toBeDisabled();
    const continued = await journal();
    expect(continued.admission).toEqual(zero.admission);
    expect(continued.chunks.slice(0, -1)).toEqual(chosen.chunks);
  });

  test(`issued ${hero} settles once after the finish cutoff`, async ({ page, isMobile }, info) => {
    test.skip(info.project.name !== 'mobile-portrait');
    await withIssuedQueue(page, () => useFeat(page, isMobile, hero, feat));
  });
}

async function useFeat(page: Page, isMobile: boolean, hero: string, feat: string) {
  const activate = (button: Locator) => isMobile ? button.tap() : button.click();
  await page.clock.setFixedTime(new Date(1));
  await page.goto('/tests/fixtures/issued-feat/');
  const journal = () => page.evaluate(() => JSON.parse(localStorage.getItem(
    Object.keys(localStorage).find(key => key.startsWith('fixture:ranked:v1:'))!)!));
  const play = page.getByRole('button', { name: 'Play opening replay' });
  await expect(play).toBeVisible();
  const zero = await journal();
  expect(zero).toMatchObject({ head: { through: 0 }, chunks: [], admission: { createdAt: 1, ruleset: { closesAt: 2 } } });
  await activate(play);
  const party = page.getByRole('button', { name: 'Choose feats' });
  await expect(party).toBeVisible();
  const victory = await journal();
  expect(victory.admission).toEqual(zero.admission);
  expect(victory.head.through).toBeGreaterThan(0);
  await expect(page.getByText('3 pending feat picks', { exact: true })).toBeVisible();
  await party.click();
  await page.getByRole('button', { name: `${hero}: 1 pending feat pick` }).click();
  await page.getByRole('radio', { name: new RegExp(feat) }).check();
  await page.locator('#feat-picker-confirm').click();
  await expect(page.locator('.feat-picker')).toContainText(`Learned ${feat}.`);
  const chosen = await journal();
  expect(chosen.chunks.slice(0, -1)).toEqual(victory.chunks);
  expect(chosen.admission).toEqual(zero.admission);
  expect(chosen.chunks.at(-1).inputs).toEqual([{ type: 'feat', heroId: hero.toLowerCase(), earnedTier: 2, candidateId: `class-feat:${hero.toLowerCase()}:${feat.toLowerCase().replace(' ', '-')}` }]);
  await page.clock.setFixedTime(new Date(2));
  await page.reload();
  await expect(page.getByRole('button', { name: 'New issued run' })).toBeDisabled();
  expect(await journal()).toEqual(chosen);
  await page.locator(`#dungeon-hero-${hero.toLowerCase()}`).click();
  await expect(page.locator('.dungeon-sheet')).toContainText(`Tier 2 feat: ${feat}`);
  await expect(page.locator('.dungeon-sheet')).toContainText(new RegExp('Learned: .*' + feat.toLowerCase()));
  await page.locator('#dungeon-sheet-close').click();
  await expect(page.getByText('2 pending feat picks', { exact: true })).toBeVisible();
  const other = hero === 'Fighter' ? 'ranger' : 'fighter';
  await page.locator('#dungeon-hero-' + other).click();
  await expect(page.locator('.dungeon-sheet')).toContainText('1 pending feat pick');
  await expect(page.locator('.dungeon-sheet')).not.toContainText(/second wind|mark target|frost snare/i);
  await page.reload();
  const enterCombat = page.getByRole('button', { name: 'Continue to combat' });
  const control = (await enterCombat.boundingBox())!, dungeon = (await page.locator('#dungeon-screen').boundingBox())!;
  expect(control.y + control.height).toBeLessThanOrEqual(dungeon.y);
  await activate(enterCombat);
  await activate(page.getByRole('button', { name: `Use ${feat}` }));
  return { journal, zero, chosen };
}

test('issued party uses all three picks after enrollment closes and settles once after another Continue', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile-portrait');
  const checkpoint = async () => {
    const result = decodeDungeon(await page.evaluate(key => localStorage.getItem(key)!, DUNGEON_KEYS.primary));
    if (!result.ok) throw Error('Invalid Dungeon save');
    return { phase: result.state.phase, wins: dungeonProgressStats(result.state).battlesWon,
      xp: result.state.party.map(hero => hero.xp) };
  };
  await withIssuedQueue(page, async () => {
    await page.clock.setFixedTime(new Date(1));
    await page.goto('/tests/fixtures/issued-feat/');
    await page.getByRole('button', { name: 'Play opening replay' }).tap();
    const party = page.getByRole('button', { name: 'Choose feats' });
    const choices = [['Fighter', 'Second Wind'], ['Ranger', 'Mark Target'], ['Mage', 'Frost Snare']];
    for (const [hero, feat] of choices) {
      await party.tap();
      await page.getByRole('button', { name: hero + ': 1 pending feat pick' }).tap();
      await page.getByRole('radio', { name: new RegExp(feat) }).check();
      await page.locator('#feat-picker-confirm').tap();
      await expect(page.locator('.feat-picker')).toContainText('Learned ' + feat + '.');
      await page.reload();
    }
    await expect(page.getByRole('button', { name: 'Continue to combat' })).toBeVisible();
    await expect(party).toHaveCount(0);
    for (const [hero, feat] of choices) {
      await page.locator('#dungeon-hero-' + hero.toLowerCase()).tap();
      await expect(page.locator('.dungeon-sheet')).toContainText('Tier 2 feat: ' + feat);
      await page.locator('#dungeon-sheet-close').tap();
    }
    expect(await checkpoint()).toEqual({ phase: 'ready', wins: 1, xp: [70, 70, 70] });
    await page.clock.setFixedTime(new Date(3));
    await page.reload();
    await expect(page.getByRole('button', { name: 'New issued run' })).toBeDisabled();
    const enter = page.getByRole('button', { name: 'Continue to combat' });
    const journal = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), journalKey);
    const selected = await journal();
    expect(selected.chunks.slice(-3).map((chunk: { inputs: { heroId: string }[] }) => chunk.inputs[0].heroId))
      .toEqual(['fighter', 'ranger', 'mage']);
    await enter.tap();
    await expect(page.getByRole('button', { name: 'Party victory saved' })).toBeDisabled();
    const victory = await journal();
    expect(victory.chunks.slice(0, selected.chunks.length)).toEqual(selected.chunks);
    const inputs: RankedDungeonInput[] = victory.chunks.slice(selected.chunks.length)
      .flatMap((chunk: { inputs: RankedDungeonInput[] }) => chunk.inputs);
    const feats = ['ability:second_wind', 'ability:frost_snare', 'ability:mark_target'];
    const actions = inputs
      .flatMap(input => input.type === 'combat' && input.decision.type === 'useAbility' ? [input.decision.abilityId] : []);
    expect(actions.filter(action => feats.includes(action))).toEqual(feats);
    const reward = { phase: 'ready', wins: 2, xp: [125, 125, 125] };
    expect(await checkpoint()).toEqual(reward);
    await page.reload();
    await expect(enter).toBeVisible();
    expect(await checkpoint()).toEqual(reward);
    await enter.tap();
  }, 2);
  expect(await checkpoint()).toEqual({ phase: 'defeat', wins: 2, xp: [125, 125, 125] });
});

for (const board of [rankedDungeonV2, productionFeatBoard]) test(board === rankedDungeonV2
  ? 'ordinary ranked New Game earns the vault opening through combat controls'
  : 'ordinary ranked New Game learns and uses Second Wind and Shield after reload', async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== 'desktop');
  test.setTimeout(120_000);
  await withOrdinaryRankedQueue(page, new URL(baseURL!).origin, opening.seed, async closeEnrollment => {
    const journal = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)!), ordinaryJournalKey);
    await page.goto('/');
    // Keep the victory checkpoint observable until the deliberate pickup below.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Auto-collect loot', exact: true }).uncheck();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'New Game', exact: true }).click();
    await expect(page.locator('#dungeon-map')).toBeVisible();
    const start = await journal();
    expect(start.admission).toMatchObject({ playerId, runId, seed: opening.seed, rulesetId: board.id });
    expect(start.head.through).toBe(0);
    expect(await walkDungeon(page)).toEqual(opening.inputs[0].cells);
    const entry = await dungeonSnapshot(page);
    for (const decision of opening.inputs[1].decisions as (Command | { type: 'reload' })[]) {
      await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
      const before = await readSession(page);
      if (decision.type === 'reload') {
        await page.reload();
        await expectDungeonResumed(page);
        await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
        expect((await readSession(page)).state).toEqual(before.state);
        continue;
      }
      expect(before.state.initiative[before.state.activeIndex]).toBe(decision.unitId);
      await playCommand(page, decision, before.state);
      await expect.poll(async () => (await dungeonSnapshot(page)).activeBattle?.commandCount).not.toBe(before.state.commandCount);
    }
    await expect(page.locator('#dungeon-map')).toBeVisible({ timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
    const victory = await dungeonSnapshot(page);
    const captured = await journal();
    expect(captured.admission).toEqual(start.admission);
    const inputs: RankedDungeonInput[] = captured.chunks.flatMap((chunk: { inputs: RankedDungeonInput[] }) => chunk.inputs);
    expect(inputs).toEqual([
      ...opening.inputs[0].cells!.map(destination => ({ type: 'walk', destination })),
      ...opening.inputs[1].decisions!.map(decision => {
        if (decision.type === 'reload') return { type: 'reload', atCommand: 7 };
        // The rail records a single missile as a unit target, unlike the vault's allocation list.
        const targets = decision.target?.missileTargets;
        if (targets) expect(targets).toHaveLength(1);
        return { type: 'combat', decision: targets ? { ...decision, target: { unitId: targets[0] } } : decision };
      }),
    ]);
    if (board === productionFeatBoard) {
      expect(victory.party.map(hero => hero.xp)).toEqual([70, 70, 70]);
      await page.locator('#dungeon-feat-party').click();
      await page.locator('#feat-entry-mage').click();
      await page.getByRole('radio', { name: /Shield/ }).check();
      await page.locator('#feat-picker-confirm').click();
      await expect(page.locator('.feat-picker')).toContainText('Learned Shield.');
      await page.locator('#feat-picker-defer').click();
      await page.locator('#dungeon-feat-party').click();
      await page.locator('#feat-entry-fighter').click();
      await page.getByRole('radio', { name: /Second Wind/ }).check();
      await page.locator('#feat-picker-confirm').click();
      await expect(page.locator('.feat-picker')).toContainText('Learned Second Wind.');
      await page.locator('#feat-picker-defer').click();
      await page.reload();
      await expect(page.locator('#dungeon-map')).toBeVisible();
      await page.locator('#dungeon-hero-fighter').click();
      await expect(page.locator('.dungeon-sheet')).toContainText('Second Wind');
      await page.locator('#dungeon-sheet-close').click();
      expect((await journal()).chunks.flatMap((chunk: { inputs: unknown[] }) => chunk.inputs)).toEqual([...inputs,
        { type: 'feat', heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:shield' },
        { type: 'feat', heroId: 'fighter', earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' }]);
    } else {
      await expect(page.locator('#dungeon-feat-party')).toHaveCount(0);
      // Read-only compatibility check. No feat admission or picks are written into the v2 run.
      const earned = replayFirstRankedVictory(runId, opening.seed, rankedDungeonFeatsL10, inputs);
      if (!earned) throw Error('Opening did not replay');
      expectSameProgress(victory, earned);
      const policy = rankedDungeonFeatPolicy(rankedDungeonFeatsL10)!;
      const candidates = [['fighter', 'second-wind'], ['ranger', 'mark-target'], ['mage', 'frost-snare']] as const;
      for (const [id, feat] of candidates) {
        const xp = earned.party.find(hero => hero.heroId === id)!.xp;
        expect(xp).toBe(70);
        const offer = policy[id](xp)?.offer;
        expect(offer?.earnedTier).toBe(2);
        expect(offer?.options.map(option => option.id)).toContain('class-feat:' + id + ':' + feat);
      }
    }
    const loot = { instanceId: runId + ':floor:1:reward:0:loot', itemId: 'item:warding_charm' };
    expect(victory.floors[0].loot).toEqual([expect.objectContaining({ id: loot.instanceId, remaining: 1 })]);
    await closeEnrollment();
    await collectDungeonEncounterLoot(page, entry, 'keyboard');
    const collected = await dungeonSnapshot(page);
    expect(collected.ownership.equipment).toEqual([loot]);
    expect(collected.floors[0].loot).toEqual([expect.objectContaining({ id: loot.instanceId, remaining: 0 })]);
    await page.getByRole('link', { name: 'Main menu' }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.locator('#dungeon-map')).toBeVisible();
    expectSameProgress(await dungeonSnapshot(page), collected);
    expect(await walkDungeon(page)).toEqual(opening.inputs[4].cells);
    let healed = false, shielded = false;
    for (let turns = 0; turns < 100; turns++) {
      await expect.poll(async () => (await dungeonSnapshot(page)).phase === 'defeat' ||
        await page.locator('#game').getAttribute('data-phase') === 'player').toBe(true);
      const state = await dungeonSnapshot(page);
      if (state.phase === 'defeat') break;
      const battle = state.activeBattle!;
      if (board === productionFeatBoard && !shielded && battle.initiative[battle.activeIndex] === 3) {
        await playCommand(page, { type: 'useAbility', unitId: 3, abilityId: 'ability:shield', target: { unitId: 3 } }, battle);
        await expect.poll(async () => (await dungeonSnapshot(page)).activeBattle?.units.find(unit => unit.id === 3)?.mageShield?.remaining).toBe(2);
        shielded = true;
      } else if (board === productionFeatBoard && !healed && battle.initiative[battle.activeIndex] === 1) {
        const hp = battle.units.find(unit => unit.id === 1)!.hp;
        await playCommand(page, { type: 'useAbility', unitId: 1, abilityId: 'ability:second_wind', target: { unitId: 1 } }, battle);
        await expect.poll(async () => (await dungeonSnapshot(page)).activeBattle?.units.find(unit => unit.id === 1)?.hp).toBeGreaterThan(hp);
        healed = true;
      } else await endTurn(page);
      await expect.poll(async () => (await dungeonSnapshot(page)).activeBattle?.commandCount).not.toBe(state.activeBattle!.commandCount);
    }
    await expect(page.getByRole('heading', { name: 'Dungeon defeat', exact: true })).toBeVisible();
    const final = await dungeonSnapshot(page);
    expect(final.party.map(hero => hero.xp)).toEqual([70, 70, 70]);
    expect(final.ownership.equipment).toEqual([loot]);
    expect(final.floors[0].loot).toEqual(collected.floors[0].loot);
    expect(dungeonProgressStats(final).battlesWon).toBe(1);
    if (board === productionFeatBoard) {
      expect(healed).toBe(true);
      expect(shielded).toBe(true);
    }
  }, board);
});

test('ranked shop reconciles a lost response with the owner profile across reload', async ({ page, baseURL, isMobile }) => {
  await rankedShopJourney(page, new URL(baseURL!).origin, isMobile);
});

test('ranked profile preserves issued gear and account exchanges after reload', async ({ page, baseURL, isMobile }) => {
  await rankedShopJourney(page, new URL(baseURL!).origin, isMobile, true);
});

test('ranked materials recover a verified gathering grant after a lost response', async ({ page, baseURL, isMobile }) => {
  await rankedShopJourney(page, new URL(baseURL!).origin, isMobile, true, true);
});

test('ranked materials recover one unit at 98 of 99 and preserve the surplus after sign-out', async ({ page, baseURL, isMobile }) => {
  await rankedShopJourney(page, new URL(baseURL!).origin, isMobile, true, 'partial');
});

test('ranked workshop restores a lost craft reply and keeps Rare gear only on the issuing profile', async ({page,baseURL,isMobile}) => {
  await rankedShopJourney(page,new URL(baseURL!).origin,isMobile,false,'workshop');
});
