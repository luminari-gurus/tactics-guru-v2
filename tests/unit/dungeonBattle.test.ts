import { readFileSync } from 'node:fs';
import { hasHealGoblinCap, readReplay } from '../../src/domain/battle';
import { hashJson } from '../../src/domain/contentIdentity';
import type { Replay } from '../../src/domain/types';
import { DungeonSession } from '../../src/app/DungeonSession';
import { showsSnareBadge } from '../../src/phaser/abilityPresentation';
import { HERO_PROGRESSION } from '../../src/content/progression';
import { progressHero } from '../../src/domain/progression';
import { atDownstairs, atStairApproach, atEncounter, checkedDungeon, guardianFirstRewardFixture, savedBiomeEncounter, snaredDefeatBoundary, stagedMageAbility, withLegacySight } from '../helpers/dungeonFixtures';
import { freshDungeon, freshLocalDungeon, floorDescriptor, floorMap, startDungeonBattle, readDungeon, travelDungeon, stepDungeon } from '../../src/domain/dungeon';
import { guardedBoundary } from '../helpers/guardedBoundary';
import { combatStats } from '../../src/domain/effects';
import { assert,expect,it } from 'vitest';
import { previewSupportAbility } from '../../src/domain/combat';
import { dungeonJourney, dungeonVictoryBoundary, walkWitness, rangerJourney, selectMageJourney, MAGE_JOURNEY_SEEDS, FIGHTER_JOURNEY_SEED, healedFighterBoundary, shamanJourney, fighterJourney } from '../helpers/dungeonFixtures';
import { DUNGEON_VICTORY_RECOVERY, SURVIVOR_VICTORY_RECOVERY, dungeonStairStatus, dungeonBattle, acceptDungeonBattle, dungeonItem, dungeonBoundary, type DungeonState } from '../../src/domain/dungeon';
import { rankedDungeonV1, rankedDungeonV2 } from '../../src/domain/rankedDungeonVersions';
import { BattleSession } from '../../src/app/BattleSession';
import { playerDecision } from '../helpers/playerPolicy';
import { encodeDungeon,decodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { dungeonContent } from '../../src/content/dungeon';
import { dispatch, replayCommandSequence } from '../../src/domain/turns';
import { BERSERKER_ENCOUNTER_POLICY, HAZARD_ENCOUNTER_POLICY, EXPANDED_ENCOUNTER_POLICY, LEGACY_ENCOUNTER_POLICY, MAGE_ARMOR_ENCOUNTER_POLICY } from '../../src/domain/dungeonEncounters';
import { freshExploration } from '../../src/domain/exploration';
import { createDungeonStorage, DUNGEON_BACKUP_CHECKPOINT_KEY, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';

it.each([false, true])('settles recovery once with the victory reward (ground loot: %s)', groundLoot => {
  const fixture = dungeonVictoryBoundary(13, 0, groundLoot);
  assert(fixture);
  const entry = fixture.snapshot;
  const before = entry.activeBattle;
  assert(before);
  const win = dispatch(before, fixture.command, dungeonBattle(entry)!.catalog);
  assert(win.ok && win.state.outcome === 'playerWin');
  const fighter = entry.party.find(hero => hero.heroId === 'fighter')!;
  const battle = { ...win.state, units: win.state.units.map(unit => {
    if (unit.defId === 'fighter') return { ...unit, hp: fighter.maxHp - Number(groundLoot) };
    if (unit.defId === 'ranger') return { ...unit, hp: 5 };
    if (unit.defId === 'mage') return { ...unit, hp: 0 };
    return unit;
  }) };
  const local: DungeonState = { ...entry, victoryRecovery: DUNGEON_VICTORY_RECOVERY };
  const ordinary = acceptDungeonBattle(entry, battle);
  const recovered = acceptDungeonBattle(local, battle);
  assert(ordinary.ok && recovered.ok);
  expect(recovered.recovery).toEqual([
    ...(groundLoot ? [{ heroId: 'fighter', hp: 1, revived: false }] : []),
    { heroId: 'ranger', hp: 2, revived: false },
    { heroId: 'mage', hp: 1, revived: true },
  ]);
  expect(recovered.state).toEqual({
    ...ordinary.state, victoryRecovery: DUNGEON_VICTORY_RECOVERY,
    party: ordinary.state.party.map(hero => ({ ...hero, hp: { fighter: fighter.maxHp, ranger: 7, mage: 1 }[hero.heroId] })),
  });
  expect(ordinary.recovery).toBeUndefined();
  expect(recovered.state.phase).toBe(groundLoot ? 'ready' : 'reward');
  expect(acceptDungeonBattle(recovered.state, battle)).toEqual({ ok: false, reason: 'staleBoundary' });

  const loss = acceptDungeonBattle(local, { ...battle, outcome: 'playerLoss',
    units: before.units.map(unit => unit.side === 'player' ? { ...unit, hp: 0 } : unit) });
  assert(loss.ok);
  expect(loss.recovery).toBeUndefined();
  expect(loss.state.party.map(hero => hero.hp)).toEqual([0, 0, 0]);
  expect(loss.state.floors[0].completed).toBe(0);
});

it.each([
  ['revive-at-one', (): DungeonState => ({ ...freshDungeon('recovery', 3, BERSERKER_ENCOUNTER_POLICY, true), victoryRecovery: DUNGEON_VICTORY_RECOVERY }), [15, 1, 1]],
  ['survivor-only', (): DungeonState => ({ ...freshDungeon('recovery', 3, BERSERKER_ENCOUNTER_POLICY, true), victoryRecovery: SURVIVOR_VICTORY_RECOVERY }), [15, 0, 0]],
  [rankedDungeonV1.id, () => freshDungeon('recovery', 3, rankedDungeonV1.encounterPolicy, true), [13, 0, 0]],
  [rankedDungeonV2.id, () => freshDungeon('recovery', 3, rankedDungeonV2.encounterPolicy, true), [13, 0, 0]],
] as const)('preserves %s settlement across reload when Ranger and Mage fall', (_name, create, expectedHp) => {
  const fixture = dungeonVictoryBoundary(3, 0, true, create());
  assert(fixture);
  const savedBattle = encodeDungeon(fixture.snapshot);
  assert(savedBattle.ok);
  const entry = checkedDungeon(decodeDungeon(savedBattle.text));
  const { catalog } = dungeonBattle(entry)!;
  expect(catalog.heroes.mage.stats.armorClass).toBe(11);
  const win = dispatch(entry.activeBattle!, fixture.command, catalog);
  assert(win.ok && win.state.outcome === 'playerWin');
  expect(win.state.units.filter(unit => unit.side === 'player').map(unit => unit.hp)).toEqual([13, 0, 0]);
  const settled = checkedDungeon(acceptDungeonBattle(entry, win.state));
  const savedParty = encodeDungeon(settled);
  assert(savedParty.ok);
  const restored = checkedDungeon(decodeDungeon(savedParty.text));
  expect(restored).toEqual(settled);
  expect(restored.party.map(hero => hero.hp)).toEqual(expectedHp);
  expect(restored.party.map(hero => hero.xp)).toEqual([30, 0, 0]);
});

it('keeps a local Mage standing for XP without changing a saved v10 fight on the same seed', () => {
  // Even loot odds give this seed the Warding Charm the Mage equips below.
  const { lootTiers: _, ...local } = freshLocalDungeon('mage-armor', 2);
  const prior: DungeonState = { ...freshDungeon(local.id, local.seed, HAZARD_ENCOUNTER_POLICY, true), victoryRecovery: DUNGEON_VICTORY_RECOVERY };
  expect(local.encounterPolicy).toBe(MAGE_ARMOR_ENCOUNTER_POLICY);
  const finish = (start: DungeonState, armor: number) => {
    const fixture = dungeonVictoryBoundary(start.seed, 0, true, start);
    assert(fixture);
    const save = encodeDungeon(fixture.snapshot);
    assert(save.ok);
    const entry = checkedDungeon(decodeDungeon(save.text));
    const { catalog } = dungeonBattle(entry)!;
    expect(catalog.heroes.mage.stats).toMatchObject({ maxHp: 11, armorClass: armor });
    const win = dispatch(entry.activeBattle!, fixture.command, catalog);
    assert(win.ok && win.state.outcome === 'playerWin');
    return checkedDungeon(acceptDungeonBattle(entry, win.state));
  };
  const current = finish(local, 13), old = finish(prior, 11);
  expect(current.party.slice(0, 2)).toEqual(old.party.slice(0, 2));
  expect(old.party[2]).toMatchObject({ heroId: 'mage', hp: 1, xp: 0 });
  expect(current.party[2]).toMatchObject({ heroId: 'mage', hp: 8, xp: 30 });

  const loot = current.floors[0].loot![0];
  expect(loot.itemId).toBe('item:warding_charm');
  const collected = checkedDungeon(stepDungeon(current, { id: current.id, revision: current.revision, depth: 1, destination: loot.cell }));
  const equipped = checkedDungeon(dungeonItem(collected, { ...dungeonBoundary(collected), type: 'equipItem',
    heroId: 'mage', slot: 'charm', instanceId: collected.ownership.equipment[0].instanceId }));
  const next = walkWitness(equipped);
  const saved = encodeDungeon(next);
  assert(saved.ok);
  expect(dungeonBattle(checkedDungeon(decodeDungeon(saved.text)))!.catalog.heroes.mage.stats.armorClass).toBe(14);
});

it.each([5, 42])('settles the final Dungeon victory after resolving progression for seed %s', seed => {
  const fixture = dungeonVictoryBoundary(seed, 2);
  assert(fixture);
  const entry = fixture.snapshot;
  const win = dispatch(entry.activeBattle, fixture.command, dungeonBattle(entry)!.catalog);
  assert(win.ok && win.state.outcome === 'playerWin');
  const ordinary = acceptDungeonBattle(entry, win.state);
  const recovered = acceptDungeonBattle({ ...entry, victoryRecovery: SURVIVOR_VICTORY_RECOVERY }, win.state);
  assert(ordinary.ok && recovered.ok);
  expect(recovered.state.floors[0].completed).toBe(3);
  expect(recovered.state.offer).toEqual(ordinary.state.offer);
  const leveled = recovered.state.party.filter((hero, index) => hero.level > entry.party[index].level);
  if (seed === 42) {
    expect(leveled.map(hero => hero.heroId)).toEqual(['fighter', 'ranger']);
    for (const hero of leveled) expect(hero.hp).toBe(hero.maxHp);
    expect(recovered.recovery).toBeUndefined();
  } else {
    expect(ordinary.state.party.find(hero => hero.heroId === 'ranger')).toMatchObject({ hp: 5, maxHp: 17 });
    expect(recovered.state.party.find(hero => hero.heroId === 'ranger')).toMatchObject({ hp: 8, maxHp: 17 });
    expect(recovered.recovery).toContainEqual({ heroId: 'ranger', hp: 3, revived: false });
  }
});

it.each(['ability:frost_snare', 'ability:magic_missile'] as const)('replays and restores a staged Mage cast of %s', abilityId => {
  const { state, command } = stagedMageAbility(abilityId);
  const built = dungeonBattle(state)!;
  const battle = new BattleSession(built.catalog, state.activeBattle!, built.state.seed, undefined, false, built.battlefield);
  assert(battle.prepare(command).ok);
  const step = battle.confirm(); assert(step);
  const history = battle.continuation!;
  expect(replayCommandSequence(history.snapshot, history.commands, built.catalog))
    .toEqual({ ok: true, state: step.after, events: step.events });
  if (abilityId === 'ability:magic_missile') expect(step.events.filter(event => event.type === 'missileRolled')).toHaveLength(2);
  const accepted = acceptDungeonBattle(state, step.after); assert(accepted.ok);
  const saved = encodeDungeon(accepted.state); assert(saved.ok);
  const restored = decodeDungeon(saved.text); assert(restored.ok && restored.state.activeBattle);
  expect(restored.state).toEqual(accepted.state);
  const resumed = new BattleSession(built.catalog, restored.state.activeBattle, built.state.seed);
  expect(resumed.state).toEqual(step.after);
  expect(resumed.events).toEqual([]);
});

it.each(['ability:pinning_shot', 'ability:frost_snare'] as const)('projects Snared badges after restoring %s', abilityId => {
  const { state, command } = stagedMageAbility('ability:frost_snare');
  const initial = state.activeBattle!;
  const mage = initial.units.find(unit => unit.defId === 'mage')!;
  const ranger = initial.units.find(unit => unit.defId === 'ranger')!;
  const actor = abilityId === 'ability:pinning_shot' ? ranger : mage;
  // Both abilities need a legal target. Put the Ranger on the Mage's casting tile for Pin.
  const units = actor === mage ? initial.units : initial.units.map(unit => {
    if (unit === mage) return { ...unit, cell: ranger.cell };
    if (unit === ranger) return { ...unit, cell: mage.cell };
    return unit;
  });
  const before = { ...initial, units, activeIndex: initial.initiative.indexOf(actor.id) };
  const cast = dispatch(before, { ...command, unitId: actor.id, abilityId }, dungeonBattle(state)!.catalog);
  assert(cast.ok);
  const saved = encodeDungeon({ ...state, activeBattle: cast.state });
  assert(saved.ok);
  const restored = decodeDungeon(saved.text);
  assert(restored.ok && restored.state.activeBattle);
  const restoredUnits = restored.state.activeBattle.units;
  expect(restoredUnits.find(unit => unit.id === command.target.unitId)?.movementBlock).toEqual({ sourceId: actor.id, abilityId });
  expect(restoredUnits.filter(unit => showsSnareBadge(unit, restoredUnits)).map(unit => unit.id))
    .toEqual(abilityId === 'ability:frost_snare' ? [command.target.unitId] : []);
});

it('keeps the restored Snared badge through unrelated turns until the target ends its turn', () => {
  const { state, command } = stagedMageAbility('ability:frost_snare');
  const built = dungeonBattle(state)!;
  const cast = dispatch(state.activeBattle!, command, built.catalog);
  assert(cast.ok);
  const saved = encodeDungeon({ ...state, activeBattle: cast.state });
  assert(saved.ok);
  const restored = decodeDungeon(saved.text);
  assert(restored.ok && restored.state.activeBattle);
  const battle = new BattleSession(built.catalog, restored.state.activeBattle, built.state.seed, undefined, false, built.battlefield);
  const targetId = command.target.unitId;
  const visible = () => battle.state.units.filter(unit => showsSnareBadge(unit, battle.state.units)).map(unit => unit.id);
  const events = [];
  for (const unitId of [3, 2, 1]) {
    expect(visible()).toEqual([targetId]);
    expect(battle.active.id).toBe(unitId);
    assert(battle.prepare({ type: 'endTurn', unitId }).ok);
    const wait = battle.confirm();
    assert(wait);
    battle.finishPresentation(wait.token);
    while (battle.phase === 'enemy') {
      const step = battle.nextEnemy();
      assert(step);
      events.push(...step.events);
      battle.finishPresentation(step.token);
    }
  }
  const archer = events.findIndex(event => event.type === 'attackRolled' && event.unitId === 5);
  expect(archer).toBeGreaterThanOrEqual(0);
  expect(events.slice(archer + 1)).toContainEqual({ type: 'turnEnded', unitId: targetId });
  expect(events).toContainEqual({ type: 'movementBlockExpired', unitId: targetId, sourceId: command.unitId, abilityId: command.abilityId });
  expect(visible()).toEqual([]);
});

it.each(['source', 'target'] as const)('removes the Snared badge on legal %s defeat', kind => {
  const fixture = snaredDefeatBoundary(kind);
  const before = fixture.state.activeBattle!.units;
  expect(showsSnareBadge(before.find(unit => unit.id === fixture.targetId)!, before)).toBe(true);
  const replay = replayCommandSequence(fixture.initial, fixture.commands, dungeonBattle(fixture.state)!.catalog);
  assert(replay.ok);
  expect(replay.state).toEqual(fixture.expected);
  expect(replay.events).toContainEqual({
    type: 'movementBlockExpired', unitId: fixture.targetId, sourceId: 3, abilityId: 'ability:frost_snare',
  });
  const after = replay.state.units;
  expect(after.find(unit => unit.id === fixture.defeatedId)?.hp).toBe(0);
  const target = after.find(unit => unit.id === fixture.targetId)!;
  expect(target.movementBlock).toBeUndefined();
  expect(showsSnareBadge(target, after)).toBe(false);
});

it.each([[10, 11], [10, 15]])('saves a draught in checkpoint/battle formats %i/%i and settles stock on either outcome', (checkpointFormat, battleFormat) => {
  const base = freshDungeon('draught-test', 13);
  const ready = { ...base, party: base.party.map(hero => ({ ...hero, hp: 4 })),
    ownership: { ...base.ownership, consumables: [{ itemId: 'item:healing_draught' as const, quantity: 2 }] } };
  const atContact = atEncounter(ready);
  const started = startDungeonBattle(battleFormat === 11 ? withLegacySight(atContact) : atContact);
  assert(started.ok && started.state.activeBattle);
  const built = dungeonBattle(started.state)!;
  const battle = new BattleSession(built.catalog, started.state.activeBattle, built.state.seed, undefined, true, built.battlefield);
  while (battle.phase === 'enemy') { const step = battle.nextEnemy(); assert(step); battle.finishPresentation(step.token); }
  const before = battle.state, actor = battle.active;
  const use = { type: 'drinkDraught', unitId: actor.id } as const;
  assert(battle.prepare(use).ok);
  const step = battle.confirm(); assert(step);
  expect(step.after.rng).toEqual(before.rng);
  expect(dispatch(step.after, use, built.catalog)).toEqual({ ok: false, reason: 'alreadyActed' });
  const updated = acceptDungeonBattle(started.state, step.after); assert(updated.ok);
  const bytes = new Map<string,string>();
  let duringPrimaryWrite: (() => void) | undefined;
  const adapter = {
    getItem: (key: string) => bytes.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key === DUNGEON_KEYS.primary) duringPrimaryWrite?.();
      bytes.set(key, value);
    },
    removeItem: (key: string) => { bytes.delete(key); },
  };
  const storage = createDungeonStorage(() => adapter);
  expect(storage.save(started.state).ok).toBe(true);
  const checkpoint = storage.inspect().backup.text!;
  expect(JSON.parse(checkpoint)).toMatchObject({format:checkpointFormat,payload:{phase:'ready',activeBattle:null}});
  expect(storage.save(updated.state).ok).toBe(true);
  expect(storage.inspect().backup.text).toBe(checkpoint);
  expect(JSON.parse(storage.inspect().primary.text!).format).toBe(battleFormat);
  const remover = createDungeonStorage(() => adapter);
  const reviewed = remover.inspect().backup; assert(reviewed.status === 'valid');
  const previousPrimary = storage.lastSavedText();
  const retained = { ...updated.state, revision: updated.state.revision + 1 };
  duringPrimaryWrite = () => {
    expect(remover.remove('backup', reviewed.text, reviewed.checkpoint ?? null)).toEqual({ ok: true });
  };
  expect(storage.save(retained, previousPrimary)).toEqual({ ok: false, reason: 'uncertainWrite' });
  expect(storage.lastSavedText()).toBe(previousPrimary);
  expect(storage.save(retained)).toEqual({ ok: false, reason: 'uncertainWrite' });
  const recovery = storage.inspect();
  expect(recovery.backup.status).toBe('missing');
  expect(storage.acknowledge(recovery)).toBe(true);
  duringPrimaryWrite = undefined;
  expect(storage.save(retained, recovery.primary.text)).toEqual({ ok: true });
  if (battleFormat === 15) {
    const replacement = storage.inspect();
    assert(replacement.backup.status === 'valid' && replacement.backup.checkpoint);
    duringPrimaryWrite = () => { bytes.delete(DUNGEON_BACKUP_CHECKPOINT_KEY); };
    expect(storage.save(retained, replacement.primary.text)).toEqual({ ok: false, reason: 'uncertainWrite' });
    expect(storage.inspect().backup.text).toBe(replacement.backup.text);
  }
  expect(updated.state.ownership).toEqual(ready.ownership);
  const wire = encodeDungeon(updated.state); assert(wire.ok);
  const resumed = decodeDungeon(wire.text); assert(resumed.ok && resumed.state.activeBattle);
  expect(resumed).toEqual(updated);
  const replay = battle.replay!;
  expect(replayCommandSequence(replay.initial, replay.commands, built.catalog)).toEqual({ ok: true, state: step.after, events: battle.events });
  const hydrated = resumed.state.activeBattle;
  expect(readDungeon({ ...resumed.state, activeBattle: { ...hydrated, draughts: { ...hydrated.draughts!, stock: 3 } } }).ok).toBe(false);
  for (const outcome of ['playerWin', 'playerLoss'] as const) {
    const state = { ...hydrated, outcome, units: hydrated.units.map(unit =>
      unit.side === (outcome === 'playerWin' ? 'enemy' : 'player') ? { ...unit, hp: 0 } : unit) };
    const finished = acceptDungeonBattle(resumed.state, state); assert(finished.ok);
    expect(finished.state.ownership.consumables).toEqual([{ itemId: 'item:healing_draught', quantity: 1 }]);
    expect(finished.state.activeBattle).toBeNull();
    expect(acceptDungeonBattle(finished.state, state)).toEqual({ ok: false, reason: 'staleBoundary' });
  }
});

// This plays two encounters and validates the dungeon state after each command.
it('settles the last earned draught after playing the next encounter to completion', () => {
  const witness = dungeonVictoryBoundary(13);
  assert(witness);
  const won = dispatch(witness.snapshot.activeBattle, witness.command, dungeonBattle(witness.snapshot)!.catalog);
  assert(won.ok);
  const reward = acceptDungeonBattle(witness.snapshot, won.state);
  assert(reward.ok && reward.state.offer);
  const claimed = dungeonItem(reward.state, {
    ...dungeonBoundary(reward.state), type: 'claimReward', offerId: reward.state.offer.id, itemId: 'item:healing_draught',
  });
  assert(claimed.ok);
  let dungeon = walkWitness(claimed.state);
  const source = dungeonBattle(dungeon)!;
  const battle = new BattleSession(source.catalog, dungeon.activeBattle!, source.state.seed, undefined, true, source.battlefield);
  let used = false;
  for (let i = 0; i < 500 && battle.state.outcome === 'ongoing'; i++) {
    const drink = { type: 'drinkDraught', unitId: battle.active.id } as const;
    if (battle.phase === 'enemy') {
      const step = battle.nextEnemy();
      assert(step);
      battle.finishPresentation(step.token);
    } else {
      const command = !used && battle.preview(drink).ok ? drink : playerDecision(battle.state, source.catalog);
      const before = battle.state, actor = battle.active;
      assert(battle.prepare(command).ok);
      const step = battle.confirm();
      assert(step);
      battle.finishPresentation(step.token);
      if (command === drink) {
        used = true;
        expect(battle.state.rng).toEqual(before.rng);
        expect(battle.state.units.find(unit => unit.id === actor.id)!.hp).toBeGreaterThan(actor.hp);
      }
    }
    const accepted = acceptDungeonBattle(dungeon, battle.state);
    assert(accepted.ok);
    dungeon = accepted.state;
  }
  expect(used).toBe(true);
  expect(dungeon.activeBattle).toBeNull();
  expect(dungeon.ownership.consumables).toEqual([]);
  expect(acceptDungeonBattle(dungeon, battle.state)).toEqual({ ok: false, reason: 'staleBoundary' });
  const encoded = encodeDungeon(dungeon);
  assert(encoded.ok);
  expect(decodeDungeon(encoded.text)).toEqual({ ok: true, state: dungeon });
}, 15_000);

function legacyShamanBattle() {
  const fixture = 'tests/fixtures/saves/issue-476';
  const text = readFileSync(`${fixture}/legacy-dungeon.json`, 'utf8');
  const decoded = decodeDungeon(text);
  assert(decoded.ok && decoded.state.activeBattle);
  const built = dungeonBattle(decoded.state);
  assert(built);
  const record = JSON.parse(readFileSync(`${fixture}/legacy-replay.json`, 'utf8')) as {
    seed: number; shamanId: number; casts: number; prefixCommands: number; outcome: string; resultHash: string;
    replay: Replay & { battlefield: unknown };
  };
  const { battlefield, ...replay } = record.replay;
  expect(battlefield).toEqual(built.battlefield);
  const read = readReplay(replay, built.catalog);
  assert(read.ok);
  return { snapshot: decoded.state, active: decoded.state.activeBattle, text, built, record, replay: read.replay };
}

it('preserves the baseline Elite save, zero-command entry and third heal through Continue and replay', async () => {
  const { snapshot, active, text, built, record, replay } = legacyShamanBattle();
  expect(record).toMatchObject({ seed: 308, shamanId: 6, casts: 3, prefixCommands: 46, outcome: 'playerWin' });
  expect(built.selection.kind).toBe('elite');
  expect(hasHealGoblinCap(active.units)).toBe(false);
  expect(built.state).toEqual(replay.initial);
  expect(encodeDungeon(snapshot)).toEqual({ ok: true, text: text.trimEnd() });

  const zero = await new DungeonSession({ ...snapshot, activeBattle: replay.initial }, null).startEncounter();
  assert(zero);
  expect(zero.state).toEqual(replay.initial);
  expect(zero.replay?.initial).toEqual(replay.initial);

  const prefix = replayCommandSequence(built.state, replay.commands.slice(0, record.prefixCommands), built.catalog);
  assert(prefix.ok);
  expect(prefix.state).toEqual(active);
  expect(prefix.events.filter(event => event.type === 'healed')).toHaveLength(2);
  const continued = replayCommandSequence(active, replay.commands.slice(record.prefixCommands), built.catalog);
  assert(continued.ok);
  expect(continued.events.filter(event => event.type === 'healed')).toHaveLength(1);
  const full = replayCommandSequence(built.state, replay.commands, built.catalog);
  assert(full.ok);
  expect(full.state).toEqual(continued.state);
  expect(full.events).toEqual([...prefix.events, ...continued.events]);
  expect(full.state.outcome).toBe(record.outcome);
  // The legacy fingerprint predates the display metadata on attack rolls.
  const events = full.events.map(event => {
    if (event.type !== 'attackRolled') return event;
    const { bonusBreakdown, ...roll } = event;
    return roll;
  });
  expect(hashJson({ state: full.state, events })).toBe(record.resultHash);

  const completed = acceptDungeonBattle(snapshot, continued.state);
  assert(completed.ok);
  const next = startDungeonBattle(atEncounter(completed.state, 0));
  assert(next.ok && next.state.activeBattle);
  expect(next.state.activeBattle.units.filter(unit => unit.defId === 'goblin_shaman').map(unit => unit.healGoblinRemaining))
    .toEqual([2]);
});

it('chooses Hex instead of a third heal in the seeded Elite encounter with an injured Grunt', () => {
  const { built, record, replay } = legacyShamanBattle();
  const beforeThird = replayCommandSequence(built.state, replay.commands.slice(0, 62), built.catalog);
  assert(beforeThird.ok);
  const { state } = beforeThird;
  const grunt = state.units.find(unit => unit.defId === 'goblin_grunt')!;
  const archer = state.units.find(unit => unit.defId === 'goblin_archer')!;
  expect(state.initiative[state.activeIndex]).toBe(record.shamanId);
  expect(grunt.hp).toBe(1);
  // The legacy third heal targets the Archer. Place the injured Grunt on that clear healing line.
  const capped = { ...state, units: state.units.map(unit => {
    if (unit.id === record.shamanId) return { ...unit, healGoblinRemaining: 0 };
    if (unit.id === grunt.id) return { ...unit, cell: archer.cell };
    if (unit.id === archer.id) return { ...unit, cell: grunt.cell };
    return unit;
  }) };
  const moved = dispatch(capped, { type: 'move', unitId: record.shamanId, to: { x: 8, y: 5 } }, built.catalog);
  assert(moved.ok);
  const hex = { type: 'useAbility', unitId: record.shamanId, abilityId: 'ability:weakening_hex', target: { unitId: 1 } } as const;
  const heal = { ...hex, abilityId: 'ability:heal_goblin', target: { unitId: grunt.id } };
  expect(previewSupportAbility(moved.state, hex, built.catalog).ok).toBe(true);
  const available = { ...moved.state, units: moved.state.units.map(unit => unit.id === record.shamanId
    ? { ...unit, healGoblinRemaining: 1 } : unit) };
  expect(previewSupportAbility(available, heal, built.catalog)).toMatchObject({ ok: true, healing: 4 });
  expect(dispatch(moved.state, heal, built.catalog)).toEqual({ ok: false, reason: 'useExhausted' });
  const turn = runEnemyTurn(moved.state, record.shamanId, built.catalog);
  assert(turn.ok);
  expect(turn.commands).toEqual([hex, { type: 'endTurn', unitId: record.shamanId }]);
  expect(turn.events.some(event => event.type === 'healed')).toBe(false);
  expect(turn.state.units.find(unit => unit.id === grunt.id)?.hp).toBe(1);
});

it('rebuilds a capped Shaman battle and replays it exactly across a one-cast save', async () => {
  const witness = shamanJourney(189);
  const { entry, replay } = witness;
  const entrySave = encodeDungeon(entry);
  assert(entrySave.ok);
  expect(decodeDungeon(entrySave.text)).toEqual({ ok: true, state: entry });
  expect(witness.state.outcome).toBe('playerWin');
  expect(witness.events.filter(event => event.type === 'healed')).toHaveLength(2);
  expect(witness.events.some(event => event.type === 'saveRolled' && !event.saved)).toBe(true);
  expect(witness.events.some(event => event.type === 'weakenedExpired')).toBe(true);
  const built = dungeonBattle(entry);
  assert(built);
  const { battlefield, ...record } = replay;
  const read = readReplay(record, built.catalog);
  assert(read.ok);
  expect(battlefield).toEqual(built.battlefield);
  expect(built.state).toEqual(read.replay.initial);
  expect(built.state.units.find(unit => unit.id === 6)?.healGoblinRemaining).toBe(2);
  const { commands } = read.replay;
  const firstCast = commands.findIndex(command => command.type === 'useAbility' && command.abilityId === 'ability:heal_goblin');
  assert(firstCast >= 0);
  const prefix = replayCommandSequence(built.state, commands.slice(0, firstCast + 1), built.catalog);
  assert(prefix.ok);
  const accepted = acceptDungeonBattle(entry, prefix.state);
  assert(accepted.ok);
  const encoded = encodeDungeon(accepted.state);
  assert(encoded.ok);
  const decoded = decodeDungeon(encoded.text);
  assert(decoded.ok && decoded.state.activeBattle);
  const saved = decoded.state.activeBattle;
  expect(saved.units.find(unit => unit.id === 6)?.healGoblinRemaining).toBe(1);
  expect(acceptDungeonBattle(decoded.state, built.state)).toEqual({ ok: false, reason: 'invalidBattle' });
  const uncapped = { ...saved, units: saved.units.map(({ healGoblinRemaining: _, ...unit }) => unit) };
  expect(acceptDungeonBattle(decoded.state, uncapped)).toEqual({ ok: false, reason: 'invalidBattle' });
  const continued = await new DungeonSession(decoded.state, null).startEncounter();
  assert(continued);
  expect(continued.state).toEqual(saved);
  expect(continued.replay).toBeNull();
  const suffix = replayCommandSequence(continued.state, commands.slice(firstCast + 1), built.catalog);
  assert(suffix.ok);
  expect({ state: suffix.state, events: [...prefix.events, ...suffix.events] })
    .toEqual({ state: witness.state, events: witness.events });
  const settled = acceptDungeonBattle(decoded.state, suffix.state);
  assert(settled.ok);
  expect(settled.state.activeBattle).toBeNull();
  expect(settled.state.party.every(hero => !Object.hasOwn(hero, 'weakenedBy'))).toBe(true);
});

it('retains a legal six-battle Fighter level-three witness with healing, Taunt and exact terminal replay',()=>{
  const witness=fighterJourney(FIGHTER_JOURNEY_SEED);
  expect({phase:witness.state.phase,healed:witness.healed,taunted:witness.taunted,depth:witness.depth,slot:witness.slot})
    .toEqual({phase:'defeat',healed:true,taunted:true,depth:2,slot:2});
  expect(witness.records).toHaveLength(6);
  expect(witness.state.party.find(h=>h.heroId==='fighter')!.level).toBeGreaterThanOrEqual(3);
  for(const record of witness.records) {
    const catalog=dungeonBattle(record.entry)!.catalog;let state=record.entry.activeBattle!;
    const events:import('../../src/domain/types').BattleEvent[]=[];
    for(const command of record.commands){const result=dispatch(state,command,catalog);assert(result.ok);state=result.state;events.push(...result.events);}
    expect({state,events}).toEqual({state:record.state,events:record.events});
  }
},120000);

it('retains the earlier Fighter seed outcome after ground loot removes reward choice', () => {
  const witness = fighterJourney(50);
  expect({ phase: witness.state.phase, healed: witness.healed, taunted: witness.taunted, depth: witness.depth, slot: witness.slot })
    .toEqual({ phase: 'defeat', healed: true, taunted: false, depth: 2, slot: 0 });
  expect(witness.records).toHaveLength(4);
  expect(witness.state.party.find(hero => hero.heroId === 'fighter')!.level).toBe(2);
}, 120000);

it('roundtrips live Weakened and Shaman ally healing without broadening party HP or carrying status to the next battle',()=>{
  let entry;
  for(let seed=0;seed<64&&!entry;seed++) {
    const fresh=freshDungeon('shaman-save',seed),started=startDungeonBattle(atEncounter({...fresh,party:fresh.party.map(h=>({...h,hp:4}))}));
    if(started.ok&&started.state.activeBattle!.units.some(u=>u.defId==='goblin_shaman'))entry=started.state;
  }
  assert(entry);const built=dungeonBattle(entry)!,created=entry.activeBattle!,source=created.units.find(u=>u.defId==='goblin_shaman')!;
  const initial={...created,activeIndex:created.initiative.indexOf(source.id),units:created.units.map(u=>u.side==='player'?{...u,weakenedBy:source.id}:
    u.id!==source.id?{...u,hp:1}:u)};
  const command=initial.units.filter(u=>u.side==='enemy'&&u.id!==source.id).map(u=>
    ({type:'useAbility' as const,unitId:source.id,abilityId:'ability:heal_goblin' as const,target:{unitId:u.id}}))
    .find(c=>previewSupportAbility(initial,c,built.catalog).ok);assert(command);
  const healed=dispatch(initial,command,built.catalog);assert(healed.ok);
  const snapshot={...entry,activeBattle:healed.state},encoded=encodeDungeon(snapshot);assert(encoded.ok);
  const decoded=decodeDungeon(encoded.text);assert(decoded.ok);expect(decoded.state).toEqual(snapshot);
  const target=healed.state.units.find(u=>u.side==='player')!,active={...healed.state,activeIndex:healed.state.initiative.indexOf(target.id)},wait={type:'endTurn' as const,unitId:target.id};
  expect(dispatch({...decoded.state.activeBattle!,activeIndex:active.activeIndex},wait,built.catalog)).toEqual(dispatch(active,wait,built.catalog));
  expect(readDungeon({...snapshot,activeBattle:{...healed.state,units:healed.state.units.map(u=>u.id===target.id?{...u,hp:u.hp+1}:u)}}).ok).toBe(false);
  const won={...healed.state,outcome:'playerWin' as const,units:healed.state.units.map(({weakenedBy,...u})=>u.side==='enemy'?{...u,hp:0}:u)};
  const completed=acceptDungeonBattle(entry,won);assert(completed.ok);
  expect(completed.state.party.every(h=>!Object.hasOwn(h,'weakenedBy'))).toBe(true);
  expect(dungeonBattle(completed.state)!.state.units.every(u=>u.weakenedBy===undefined)).toBe(true);
});

it('finds a legal earned Mage Snare and multi-missile journey with exact replay and terminal cleanup',()=>{
  const selected=selectMageJourney(),journey=selected.witness;
  expect(selected.range).toEqual(MAGE_JOURNEY_SEEDS);
  expect(selected.attempts.at(-1)).toEqual({seed:journey.seed,missing:[]});
  expect(selected.attempts.slice(0,-1).every(a=>a.missing.length>0)).toBe(true);
  expect({used:journey.used,phase:journey.state.phase,party:journey.state.party}).toMatchObject({used:{snare:true,missiles:true},phase:'defeat'});
  expect(journey.state.party.find(h=>h.heroId==='mage')!.level).toBeGreaterThanOrEqual(3);
  expect(journey.records.some(r=>r.events.some(e=>e.type==='movementBlockExpired'&&e.abilityId==='ability:frost_snare'))).toBe(true);
  let blocked=false,expiredAtTurnEnd=false;
  for(const record of journey.records){const catalog=dungeonBattle(record.entry)!.catalog;let state=record.entry.activeBattle!;const events:import('../../src/domain/types').BattleEvent[]=[];
    for(const command of record.commands){
      if(state.units.find(u=>u.id===command.unitId)?.movementBlock?.abilityId==='ability:frost_snare'){blocked=true;expect(command.type).not.toBe('move');}
      const result=dispatch(state,command,catalog);if(!result.ok)throw Error(result.reason);
      expiredAtTurnEnd ||= command.type==='endTurn'&&result.events.some(e=>e.type==='movementBlockExpired'&&e.unitId===command.unitId&&e.abilityId==='ability:frost_snare');
      state=result.state;events.push(...result.events);
    }
    expect(state).toEqual(record.state);expect(events).toEqual(record.events);expect(state.units.every(u=>u.movementBlock===undefined)).toBe(true);
  }
  expect(blocked&&expiredAtTurnEnd).toBe(true);
},120000);

it('bounds Mage selection, records nonqualifying outcomes and never hides unexpected witness errors',()=>{
  const {witness}=selectMageJourney(),range=[witness.seed-1,witness.seed] as const,visited:number[]=[];
  const simulate=(seed:number)=>{visited.push(seed);return seed===witness.seed?witness:{...witness,seed,used:{snare:false,missiles:false}};};
  const selected=selectMageJourney(range,simulate);
  expect(visited).toEqual([...range]);
  expect(selected.attempts).toEqual([{seed:range[0],missing:['Frost Snare','multiple missiles']},{seed:range[1],missing:[]}]);
  expect(selected.witness).toEqual(witness);
  expect(selectMageJourney([witness.seed,witness.seed]).witness).toEqual(witness);
  const rejected:number[]=[];
  expect(()=>selectMageJourney(range,seed=>{rejected.push(seed);return {...witness,seed,used:{snare:false,missiles:false}};}))
    .toThrow(`No qualifying Mage journey in ${range[0]}–${range[1]}`);
  expect(rejected).toEqual([...range]);
  const broken=new Error('unexpected simulation failure'),failures:number[]=[];
  expect(()=>selectMageJourney(range,seed=>{failures.push(seed);throw broken;})).toThrow(broken);
  expect(failures).toEqual([range[0]]);
  expect(()=>selectMageJourney([witness.seed,witness.seed],()=>({...witness,records:witness.records.map((r,i)=>i===0?{...r,events:[]}:r)})))
    .toThrow('replay diverged');
  for(const invalid of [[1,0],[-1,1],[64,80],[1,Infinity],[0,0x100000000],[1.5,2]] as const)
    expect(()=>selectMageJourney(invalid)).toThrow('1–16 ascending uint32');
},120000);

it('roundtrips active Mage Snare in dungeon continuation and clears it before the next encounter',()=>{
  const fresh=freshDungeon('mage-save',190),entry={...fresh,party:fresh.party.map(h=>progressHero(h.heroId,180,2,dungeonContent.catalog))};
  const started=startDungeonBattle(atEncounter(entry));if(!started.ok)throw Error(started.reason);
  const built=dungeonBattle(started.state)!,initial=started.state.activeBattle!,mage=initial.units.find(u=>u.defId==='mage')!,target=initial.units.find(u=>u.side==='enemy')!;
  const battle={...initial,activeIndex:initial.initiative.indexOf(target.id),units:initial.units.map(u=>u.id===target.id?{...u,movementBlock:{sourceId:mage.id,abilityId:'ability:frost_snare' as const}}:u)},snapshot={...started.state,activeBattle:battle};
  const encoded=encodeDungeon(snapshot);if(!encoded.ok)throw Error(encoded.reason);const decoded=decodeDungeon(encoded.text);if(!decoded.ok)throw Error(decoded.reason);expect(decoded.state).toEqual(snapshot);
  const wait={type:'endTurn',unitId:target.id} as const,ended=dispatch(decoded.state.activeBattle!,wait,built.catalog);if(!ended.ok)throw Error(ended.reason);expect(ended).toEqual(dispatch(battle,wait,built.catalog));expect(ended.state.units.find(u=>u.id===target.id)?.movementBlock).toBeUndefined();
  const won={...battle,outcome:'playerWin' as const,units:battle.units.map(u=>{const {movementBlock,...rest}=u;return u.side==='enemy'?{...rest,hp:0}:u;})};
  const completed=acceptDungeonBattle(started.state,won);if(!completed.ok)throw Error(completed.reason);expect(dungeonBattle(completed.state)!.state.units.every(u=>u.movementBlock===undefined)).toBe(true);
});

it('finds a legal earned Ranger level-three witness using both controls and retains replayable histories',()=>{
  const journey=rangerJourney(12);
  expect({used:journey.used,phase:journey.state.phase,party:journey.state.party}).toMatchObject({used:{mark:true,pin:true}});
  expect(journey.records.length).toBeGreaterThanOrEqual(4);
  expect(journey.state.phase).toBe('defeat');
  expect(journey.records.some(record=>record.events.some(e=>e.type==='markConsumed'))).toBe(true);
  expect(journey.state.party.find(h=>h.heroId==='ranger')!.level).toBeGreaterThanOrEqual(3);
  for(const record of journey.records) {
    const catalog=dungeonBattle(record.entry)!.catalog;let state=record.entry.activeBattle!;
    for(const command of record.commands){const result=dispatch(state,command,catalog);if(!result.ok)throw Error(result.reason);state=result.state;}
    expect(state).toEqual(record.state);
  }
},120000);

it('carries the healed Fighter through automatic stairs and restores the next battle with fresh resources', () => {
  const record = healedFighterBoundary();
  expect(record.state.units.find(unit => unit.defId === 'fighter')!.secondWindUsed).toBe(true);
  const won = checkedDungeon(acceptDungeonBattle(record.entry, record.state));
  const ready = checkedDungeon(dungeonItem(won, {
    ...dungeonBoundary(won), type: 'declineReward', offerId: won.offer!.id,
  }));
  const approach = atStairApproach(ready);
  const arrived = checkedDungeon(stepDungeon(approach, {
    id: approach.id, depth: approach.depth, revision: approach.revision, destination: approach.floors[0].descriptor.downstairs,
  }));
  expect(arrived).toMatchObject({ depth: 2, revision: approach.revision + 1 });
  expect(arrived.party).toEqual(approach.party);
  expect(arrived.ownership).toEqual(approach.ownership);
  expect(arrived.party.every(hero => !Object.hasOwn(hero, 'secondWindUsed') && !Object.hasOwn(hero, 'tauntedBy'))).toBe(true);
  const saved = encodeDungeon(arrived);
  assert(saved.ok);
  const resumed = decodeDungeon(saved.text);
  assert(resumed.ok);
  expect(resumed.state).toEqual(arrived);
  const next = walkWitness(resumed.state);
  const fighter = arrived.party.find(hero => hero.heroId === 'fighter')!;
  expect(fighter.hp).toBeGreaterThan(0);
  expect(fighter.learned).toContain('ability:second_wind');
  expect(next.activeBattle!.units.find(unit => unit.defId === 'fighter')!.hp).toBe(fighter.hp);
  expect(next.activeBattle!.units.every(unit => !unit.secondWindUsed && unit.tauntedBy === undefined)).toBe(true);
});

it('retains live Mark and Pin across dungeon continuation and keeps them out of the next encounter',()=>{
  const fresh=freshDungeon('ranger-save',190),entry={...fresh,party:fresh.party.map(h=>progressHero(h.heroId,180,2,dungeonContent.catalog))};
  const started=startDungeonBattle(atEncounter(entry));if(!started.ok)throw Error(started.reason);
  const built=dungeonBattle(started.state)!,initial=started.state.activeBattle!,ranger=initial.units.find(u=>u.defId==='ranger')!,target=initial.units.find(u=>u.side==='enemy')!;
  const battle={...initial,units:initial.units.map(u=>u.id===target.id?{...u,markedBy:ranger.id,movementBlock:{sourceId:ranger.id,abilityId:'ability:pinning_shot' as const}}:u)},snapshot={...started.state,activeBattle:battle};
  const encoded=encodeDungeon(snapshot);if(!encoded.ok)throw Error(encoded.reason);const decoded=decodeDungeon(encoded.text);if(!decoded.ok)throw Error(decoded.reason);
  expect(decoded.state).toEqual(snapshot);expect(encodeDungeon(decoded.state)).toEqual(encoded);
  const wait={type:'endTurn',unitId:battle.initiative[battle.activeIndex]} as const;expect(dispatch(decoded.state.activeBattle!,wait,built.catalog)).toEqual(dispatch(battle,wait,built.catalog));
  for(const field of ['markedBy','movementBlock'])for(const source of [1,3,64])expect(readDungeon({...snapshot,activeBattle:{...battle,units:battle.units.map(u=>u.id===target.id?{...u,[field]:source}:u)}}).ok).toBe(false);
  const old=JSON.stringify({...JSON.parse(encoded.text),format:5});expect(decodeDungeon(old)).toEqual({ok:false,reason:'incompatible'});
  const won={...battle,outcome:'playerWin' as const,units:battle.units.map(u=>{const {markedBy,movementBlock,...rest}=u;return u.side==='enemy'?{...rest,hp:0}:u;})};
  const completed=acceptDungeonBattle(started.state,won);if(!completed.ok)throw Error(completed.reason);
  expect(completed.state.party.every(h=>!Object.hasOwn(h,'markedBy')&&!Object.hasOwn(h,'movementBlock'))).toBe(true);
  expect(dungeonBattle(completed.state)!.state.units.every(u=>u.markedBy===undefined&&u.movementBlock===undefined)).toBe(true);
});
import { previewAttack } from '../../src/domain/combat';
import { planEnemyTurn, runEnemyTurn } from '../../src/domain/ai';
import { rollDie, seedRng } from '../../src/domain/rng';

it('restores bounded healing and Taunt without refreshing them and resets battle state at the next encounter',()=>{
  let entry=freshDungeon('fighter-heal',190);
  entry={...entry,party:entry.party.map(h=>progressHero(h.heroId,180,2,dungeonContent.catalog))};
  const started=startDungeonBattle(atEncounter(entry));if(!started.ok)throw Error(started.reason);
  const built=dungeonBattle(started.state)!,initial=started.state.activeBattle!;
  const active={...initial,activeIndex:initial.initiative.indexOf(1)};
  const used=dispatch(active,{type:'useAbility',unitId:1,abilityId:'ability:second_wind',target:{unitId:1}},built.catalog);if(!used.ok)throw Error(used.reason);
  const enemy=used.state.units.find(u=>u.side==='enemy')!;
  const battle={...used.state,units:used.state.units.map(u=>u.id===enemy.id?{...u,tauntedBy:1}:u)};
  const snapshot={...started.state,activeBattle:battle};
  const encoded=encodeDungeon(snapshot);if(!encoded.ok)throw Error(encoded.reason);const decoded=decodeDungeon(encoded.text);if(!decoded.ok)throw Error(decoded.reason);
  expect(decoded.state).toEqual(snapshot);expect(decoded.state.activeBattle!.units[0]).toMatchObject({hp:9,secondWindUsed:true});
  const wait={type:'endTurn',unitId:1} as const;expect(dispatch(decoded.state.activeBattle!,wait,built.catalog)).toEqual(dispatch(battle,wait,built.catalog));
  for(const [id,patch] of [[1,{hp:10}],[1,{secondWindUsed:false}],[2,{hp:3}],[enemy.id,{tauntedBy:2}]] as const)
    expect(readDungeon({...snapshot,activeBattle:{...battle,units:battle.units.map(u=>u.id===id?{...u,...patch}:u)}}).ok).toBe(false);
  const won={...used.state,outcome:'playerWin' as const,units:used.state.units.map(u=>u.side==='enemy'?{...u,hp:0}:u)};
  const completed=acceptDungeonBattle(started.state,won);if(!completed.ok)throw Error(completed.reason);
  expect(completed.state.party[0].hp).toBe(9);expect(completed.state.party[0]).not.toHaveProperty('secondWindUsed');expect(completed.state.activeBattle).toBeNull();
  expect(dungeonBattle(completed.state)!.state.units.every(u=>!u.secondWindUsed && u.tauntedBy===undefined)).toBe(true);
  const old=JSON.stringify({...JSON.parse(encoded.text),format:4});expect(decodeDungeon(old)).toEqual({ok:false,reason:'incompatible'});
});
it('legally reaches guardian victory with next-command/RNG equivalence after save/resume',()=>{
  const fixture = dungeonVictoryBoundary(5, 2); assert(fixture);
  const encoded=encodeDungeon(fixture.snapshot);expect(encoded.ok).toBe(true);if(!encoded.ok)return;
  const decoded=decodeDungeon(encoded.text);expect(decoded.ok).toBe(true);if(!decoded.ok)return;
  const catalog=dungeonBattle(fixture.snapshot)!.catalog;
  const a=dispatch(fixture.snapshot.activeBattle!,fixture.command,catalog),b=dispatch(decoded.state.activeBattle!,fixture.command,catalog);
  expect(a).toEqual(b);expect(a.ok).toBe(true);
  if(a.ok){expect(a.state.outcome).toBe('playerWin');const result=acceptDungeonBattle(decoded.state,a.state);expect(result.ok).toBe(true);if(result.ok){expect(result.state.phase).toBe('reward');expect(result.state.floors[0].completed).toBe(3);}}
},120000);

it('restores the first reward and keeps descent locked after it is claimed', () => {
  const fixture = dungeonVictoryBoundary(1, 0); assert(fixture);
  const entry = fixture.snapshot;
  const victory = dispatch(entry.activeBattle!, fixture.command, dungeonBattle(entry)!.catalog);
  assert(victory.ok && victory.state.outcome === 'playerWin');
  const pending = acceptDungeonBattle(entry, victory.state); assert(pending.ok);
  const encoded = encodeDungeon(pending.state); assert(encoded.ok);
  const restored = decodeDungeon(encoded.text); assert(restored.ok);
  expect(restored.state).toEqual(pending.state);
  expect(dungeonStairStatus(restored.state, 'descend')).toBe('reward');
  const offer = restored.state.offer; assert(offer);
  const claimed = dungeonItem(restored.state, {
    ...dungeonBoundary(restored.state), type: 'claimReward', offerId: offer.id, itemId: offer.options[0].itemId,
  });
  assert(claimed.ok);
  expect(claimed.state).toMatchObject({ phase: 'ready', offer: null });
  expect(claimed.state.ownership).not.toEqual(restored.state.ownership);
  expect(claimed.state.floors[0].completed).toBe(1);
  expect(dungeonStairStatus(claimed.state, 'descend')).toBe('encounters');
});

it('retains the accepted-command history through every legal encounter',()=>{
  const fixture = dungeonVictoryBoundary(5, 2); assert(fixture);
  for(const value of fixture.histories){
    const {replay:record,entry}=value as {replay:import('../../src/domain/types').Replay;entry:import('../../src/domain/dungeon').DungeonState};
    const catalog=dungeonBattle(entry)!.catalog;
    let state=record.initial;
    for(const command of record.commands){const next=dispatch(state,command,catalog);expect(next.ok).toBe(true);if(!next.ok)throw Error(next.reason);state=next.state;}
    expect(state.outcome).toBe('playerWin');
  }
},120000);

it.each([{ seed: 1, outcome: 'hit' }, { seed: 5, outcome: 'miss' }])(
  'continues a legal Guarded $outcome through exact dungeon save/resume and expiry', ({ seed, outcome }) => {
    const started = startDungeonBattle(atEncounter(freshDungeon('guarded-save', seed))); if (!started.ok) throw Error(started.reason);
    const built = dungeonBattle(started.state)!;
    const fixture = guardedBoundary(built.catalog, started.state.activeBattle!);
    const cast = dispatch(fixture.before, fixture.command, built.catalog); if (!cast.ok) throw Error(cast.reason);
    expect(cast.events.find(event => event.type === 'attackRolled')).toMatchObject({ result: outcome });
    const snapshot = { ...started.state, activeBattle: cast.state };
    const encoded = encodeDungeon(snapshot); if (!encoded.ok) throw Error(encoded.reason);
    const decoded = decodeDungeon(encoded.text); if (!decoded.ok) throw Error(decoded.reason);
    expect(decoded.state).toEqual(snapshot); expect(encodeDungeon(decoded.state)).toEqual(encoded);
    const fighter = decoded.state.activeBattle!.units.find(u => u.defId === 'fighter')!;
    expect(combatStats(fighter, built.catalog).armorClass).toBe(built.catalog.heroes.fighter.stats.armorClass + 2);
    let live = cast.state, resumed = decoded.state.activeBattle!;
    for (let i = 0; i < live.units.length; i++) {
      const command = { type: 'endTurn', unitId: live.initiative[live.activeIndex] };
      const a = dispatch(live, command, built.catalog), b = dispatch(resumed, command, built.catalog); expect(a).toEqual(b);
      if (!a.ok || !b.ok) throw Error('Wait rejected'); live = a.state; resumed = b.state;
    }
    expect(live.units.find(u => u.defId === 'fighter')!.guarded).toBeUndefined();
    for (const field of ['statuses', 'resources']) {
      const bad = { ...snapshot, activeBattle: { ...cast.state, units: cast.state.units.map((u, i) => i ? u : { ...u, [field]: [] }) } };
      expect(readDungeon(bad).ok).toBe(false);
    }
  });


for (const biome of ['forest', 'desert'] as const) {
  it.each(['normal', 'elite', 'vault', 'boss'] as const)(`restores the selected ${biome} %s encounter and enemy stats`, kind => {
    const { slot, state } = savedBiomeEncounter(biome, kind);
    const started = startDungeonBattle(atEncounter(state, slot)); assert(started.ok);
    const built = dungeonBattle(started.state)!;
    const encoded = encodeDungeon(started.state); assert(encoded.ok);
    const restored = decodeDungeon(encoded.text); assert(restored.ok && restored.state.activeBattle);
    expect(restored.state).toEqual(started.state);
    const rebuilt = dungeonBattle(restored.state)!;
    expect(restored.state.floors[1].descriptor.encounters[slot].selection).toMatchObject({ kind });
    const enemies = restored.state.activeBattle.units.filter(unit => unit.side === 'enemy');
    expect(enemies.length).toBeGreaterThan(0);
    for (const enemy of enemies) {
      const id = enemy.defId as keyof typeof built.catalog.enemies;
      expect(enemy.hp).toBe(built.catalog.enemies[id].stats.maxHp);
      expect(combatStats(enemy, rebuilt.catalog).armorClass).toBe(built.catalog.enemies[id].stats.armorClass);
    }
  });
}

it('uses the same scaled catalog for inspection, attack preview, AI, actual damage and replay', () => {
  const base = freshDungeon('scaled-consumers', 1);
  // Structural depth fixture isolates combat consumers; legal multi-floor play is covered separately.
  const floors = Array.from({length:10}, (_, i) => {
    const descriptor = floorDescriptor(base.seed, i + 1);
    return { descriptor, completed: i === 9 ? 0 : 3, position: descriptor.upstairs, exploration: freshExploration(descriptor.seed, descriptor.upstairs, floorMap(descriptor)) };
  });
  expect(readDungeon({...base,depth:10,floors}).ok).toBe(true);
  const built = dungeonBattle({...base, depth:10, floors})!, enemy = built.state.units.find(u=>u.side==='enemy'&&u.defId==='goblin_grunt')!, hero = built.state.units.find(u=>u.defId==='fighter')!;
  let hitSeed = 0; while (rollDie(seedRng(hitSeed),20).value !== 10) hitSeed++;
  const state: import('../../src/domain/types').BattleState = { ...built.state, rng:seedRng(hitSeed), activeIndex:built.state.initiative.indexOf(enemy.id), units:built.state.units.map(u=>u.id===enemy.id?{...u,cell:{x:4,y:0}}:u.id===hero.id?{...u,cell:{x:3,y:0}}:{...u,hp:0}) };
  const command = { type:'useAbility' as const, unitId:enemy.id, abilityId:'ability:basic_attack' as const, target:{unitId:hero.id} };
  const preview = previewAttack(state, command, built.catalog); if(!preview.ok)throw Error(preview.reason);
  expect(preview.bonus).toBe(8); expect(combatStats(enemy,built.catalog).accuracy).toBe(preview.bonus);
  expect(preview.damage).toBe((built.catalog.abilities['ability:basic_attack'] as {baseDamage:number}).baseDamage+4);
  const plan = planEnemyTurn(state,enemy.id,built.catalog); if(!plan.ok)throw Error(plan.reason);
  expect(plan.commands).toContainEqual(command);
  const result = runEnemyTurn(state,enemy.id,built.catalog); if(!result.ok)throw Error(result.reason);
  expect(result.events.find(e=>e.type==='attackRolled')).toMatchObject({bonus:preview.bonus,armorClass:preview.armorClass});
  expect(result.events.find(e=>e.type==='damaged')).toMatchObject({unitId:hero.id,damage:preview.damage,hp:hero.hp-preview.damage});
  let replay = state;
  for(const c of result.commands){const next=dispatch(replay,c,built.catalog);if(!next.ok)throw Error(next.reason);replay=next.state;}
  expect(replay).toEqual(result.state);
});

it('plays a legal full-floor witness with existing rewards and carried party HP', () => {
  const witness=dungeonJourney(5);expect(witness.won).toBe(true);
  console.info(JSON.stringify({seed:witness.seed,battles:witness.battles.map(b=>({biome:b.selection.policy===LEGACY_ENCOUNTER_POLICY?'grassland':b.selection.biome,kind:b.selection.kind,commands:b.commands,party:b.party}))}));
  expect(witness.state.depth).toBe(1);expect(witness.state.floors.every(f=>f.completed===3)).toBe(true);
},120000);

it('legally clears both biome guardians and every encounter kind with carried rewards', () => {
  const witness=dungeonJourney(4,2,true);expect(witness.won).toBe(true);
  expect(witness.state.floors.map(f=>f.completed)).toEqual([3,3]);
  expect(witness.battles).toHaveLength(6);
  let previous=[0,0,0];
  for(const battle of witness.battles){
    battle.party.forEach((hero,i)=>expect(hero.xp-previous[i]).toBe(hero.hp>0?HERO_PROGRESSION.awards[battle.selection.kind]:0));
    previous=battle.party.map(h=>h.xp);
  }

  expect([...new Set(witness.battles.map(b=>b.selection.kind))].sort()).toEqual(['boss','elite','normal','vault']);
  expect([...new Set(witness.battles.map(b=>b.selection.policy===LEGACY_ENCOUNTER_POLICY?'grassland':b.selection.biome))].sort()).toEqual(['desert','forest']);
  expect(witness.state.party.some(h=>h.hp>0)).toBe(true);
  expect(witness.state.party.filter(h=>h.hp>0).every(h=>h.xp>0 && h.level>=2)).toBe(true);
},120000);

it('clears a Wetlands floor through live traversal and resumes its saved encounters after descending', () => {
  const witness = fighterJourney(5, EXPANDED_ENCOUNTER_POLICY, 1);
  expect(witness.records.map(record => record.state.outcome)).toEqual(['playerWin', 'playerWin', 'playerWin']);
  expect(witness.state.floors[0].completed).toBe(3);

  for (const { entry } of witness.records) {
    const { selection } = dungeonBattle(entry)!;
    expect(selection).toMatchObject({ biome: 'wetlands', policy: EXPANDED_ENCOUNTER_POLICY });
    const enemies = selection.encounter.roster.filter(spawn => spawn.side === 'enemies');
    expect(entry.activeBattle!.units.filter(unit => unit.side === 'enemy').map(unit => unit.defId))
      .toEqual(enemies.map(spawn => spawn.unitId));
  }

  const entry = witness.records[0].entry;
  const encodedBattle = encodeDungeon(entry);
  assert(encodedBattle.ok);
  expect(decodeDungeon(encodedBattle.text)).toEqual({ ok: true, state: entry });

  const downstairs = travelDungeon(atDownstairs(witness.state), 'descend', witness.state.revision);
  assert(downstairs.ok);
  expect(downstairs.state.floors.map(floor => floor.descriptor.biome)).toEqual(['wetlands-v1', 'underdeep-caverns-v1']);
  expect(downstairs.state.floors[0].descriptor).toEqual(witness.state.floors[0].descriptor);
  const encoded = encodeDungeon(downstairs.state);
  assert(encoded.ok);
  expect(decodeDungeon(encoded.text)).toEqual(downstairs);
}, 30000);

function restoreDungeonSave(state: DungeonState) {
  const saved = encodeDungeon(state); assert(saved.ok);
  const restored = decodeDungeon(saved.text); assert(restored.ok);
  expect(restored.state).toEqual(state);
  return restored.state;
}

it('restores the floor-five guardian reward before and after claiming it', () => {
  const pending = restoreDungeonSave(guardianFirstRewardFixture());
  const offer = pending.offer!;
  const claimed = checkedDungeon(dungeonItem(pending, { ...dungeonBoundary(pending), type: 'claimReward',
    offerId: offer.id, itemId: offer.options[0].itemId }));
  const restored = restoreDungeonSave(claimed);
  expect(restored).toMatchObject({ depth: 5, phase: 'ready', offer: null, revision: pending.revision + 1 });
  expect(restored.ownership).not.toEqual(pending.ownership);
  expect(restored.floors[4].exploration.cleared).toEqual([2]);
});

it('wins a legal guardian-first battle and continues with an uncleared ordinary encounter', () => {
  let victory: DungeonState | undefined;
  for(let seed=1;seed<=30&&!victory;seed++) {
    const started=startDungeonBattle(atEncounter(freshDungeon('guardian-first',seed),2));
    if(!started.ok)throw Error(started.reason);
    const source=dungeonBattle(started.state)!;
    const battle=new BattleSession(source.catalog,started.state.activeBattle!,started.state.activeBattle!.seed,undefined,true,source.battlefield);
    for(let step=0;step<500&&battle.state.outcome==='ongoing';step++) {
      if(battle.phase==='enemy'){const presentation=battle.nextEnemy();if(!presentation)throw Error('enemy stalled');battle.finishPresentation(presentation.token);continue;}
      const command=playerDecision(battle.state,source.catalog);
      if(!battle.prepare(command).ok)throw Error('policy rejected');
      const presentation=battle.confirm();if(!presentation)throw Error('command rejected');battle.finishPresentation(presentation.token);
    }
    if(battle.state.outcome==='playerWin'){
      const result=acceptDungeonBattle(started.state,battle.state);if(!result.ok)throw Error(result.reason);
      victory=result.state;
    }
  }
  expect(victory).toBeDefined();if(!victory)throw Error('No legal guardian-first victory found');
  expect(victory.floors[0].exploration.cleared).toEqual([2]);
  expect(victory.offer).not.toBeNull();
  const pending = restoreDungeonSave(victory);
  const claimed=dungeonItem(pending,{...dungeonBoundary(pending),type:'claimReward',offerId:pending.offer!.id,itemId:pending.offer!.options[0].itemId});
  if(!claimed.ok)throw Error(claimed.reason);
  const resumed = restoreDungeonSave(claimed.state);
  expect(resumed).toMatchObject({ depth: 1, phase: 'ready', offer: null, revision: pending.revision + 1 });
  expect(resumed.ownership).not.toEqual(pending.ownership);
  expect(resumed.floors[0].exploration).toEqual({ ...pending.floors[0].exploration, active: null });
  const next=startDungeonBattle(atEncounter(resumed,0));if(!next.ok)throw Error(next.reason);
  expect(next.state.floors[0].exploration.active).toBe(0);
});

it('advances only the revision of an admitted ongoing battle and preserves validation precedence', () => {
  const entry = startDungeonBattle(atEncounter(freshDungeon('ongoing', 13)));
  assert(entry.ok && entry.state.activeBattle);
  const battle = entry.state.activeBattle;
  const max = Number.MAX_SAFE_INTEGER;
  for (const revision of [0, entry.state.revision, max - 1]) {
    const state = { ...entry.state, revision };
    const expected = readDungeon({ ...state, revision: revision + 1 });
    assert(expected.ok);
    expect(acceptDungeonBattle(state, battle)).toStrictEqual(expected);
    expect(state.revision).toBe(revision);
  }
  const exhausted = { ...entry.state, revision: max };
  expect(acceptDungeonBattle(exhausted, battle)).toEqual({ ok: false, reason: 'resourceLimit' });
  expect(acceptDungeonBattle(exhausted, { ...battle, seed: battle.seed + 1 }))
    .toEqual({ ok: false, reason: 'invalidBattle' });
  expect(acceptDungeonBattle({ ...entry.state, revision: -1 }, battle))
    .toEqual({ ok: false, reason: 'invalidState' });
});
