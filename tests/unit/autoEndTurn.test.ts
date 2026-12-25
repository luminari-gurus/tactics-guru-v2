import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import type { CellPosition } from '../../src/content/types';
import { previewMovement } from '../../src/domain/grid';
import type { BattleState, UnitState } from '../../src/domain/types';
import { movementLeft, turnSpent, waitPrompt } from '../../src/ui/battleActions';
import { abilitySession } from '../helpers/abilityCatalog';

describe('auto end turn preference', () => {
  beforeEach(() => { vi.resetModules(); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const load = () => import('../../src/ui/autoEndTurnPreference');
  function memory() {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };
  }

  it('is off until the player opts in and persists each choice', async () => {
    const { AUTO_END_TURN_KEY, readAutoEndTurnPreference, writeAutoEndTurnPreference } = await load();
    const storage = memory();
    expect(readAutoEndTurnPreference(storage)).toBe(false);
    storage.setItem(AUTO_END_TURN_KEY, 'unknown');
    expect(readAutoEndTurnPreference(storage)).toBe(false);
    expect(writeAutoEndTurnPreference(true, storage)).toBe(true);
    expect(storage.getItem(AUTO_END_TURN_KEY)).toBe('on');
    expect(readAutoEndTurnPreference(storage)).toBe(true);
    expect(writeAutoEndTurnPreference(false, storage)).toBe(true);
    expect(readAutoEndTurnPreference(storage)).toBe(false);
  });

  it('stays off when storage is unreadable and keeps an unsaved choice for the visit', async () => {
    const { AUTO_END_TURN_KEY, readAutoEndTurnPreference, writeAutoEndTurnPreference } = await load();
    expect(readAutoEndTurnPreference({ getItem: () => { throw Error('blocked'); }, setItem: () => {} })).toBe(false);
    const storage = memory();
    vi.stubGlobal('localStorage', { ...storage, setItem: () => { throw Error('quota'); } });
    expect(writeAutoEndTurnPreference(true)).toBe(false);
    expect(readAutoEndTurnPreference()).toBe(true);
    vi.stubGlobal('localStorage', storage);
    expect(writeAutoEndTurnPreference(false)).toBe(true);
    expect(storage.getItem(AUTO_END_TURN_KEY)).toBe('off');
    expect(readAutoEndTurnPreference()).toBe(false);
  });
});

describe('spent turn', () => {
  const base = abilitySession('fighter');
  const session = (change: Partial<UnitState>, state: BattleState = base.state) => new BattleSession(base.catalog,
    { ...state, units: state.units.map(unit => unit.id === base.active.id ? { ...unit, ...change } as UnitState : unit) }, 2, undefined, true);
  /** Box the active hero into a corner with the other units. */
  const boxedIn = (): BattleState => {
    const map = base.catalog.maps[base.state.mapId];
    const free = map.cells.filter(cell => base.catalog.terrains[cell.terrainId].walkable);
    const steps = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const around = (origin: CellPosition) => free.filter(cell => steps.some(([x, y]) => cell.x === origin.x + x && cell.y === origin.y + y));
    const others = base.state.units.filter(unit => unit.id !== base.active.id);
    const corner = free.find(cell => around(cell).length <= others.length)!;
    const walls = around(corner), rest = free.filter(cell => cell !== corner && !walls.includes(cell));
    const places = [...walls, ...rest];
    const cells = new Map(others.map((unit, i) => [unit.id, places[i]]));
    const place = ({ x, y }: CellPosition) => ({ x, y });
    return { ...base.state, units: base.state.units.map(unit => ({ ...unit, cell: place(cells.get(unit.id) ?? corner) })) };
  };

  it('needs both the movement and the action spent', () => {
    expect(turnSpent(session({}))).toBe(false);
    expect(turnSpent(session({ hasMoved: true }))).toBe(false);
    expect(turnSpent(session({ hasActed: true }))).toBe(false);
    expect(turnSpent(session({ hasMoved: true, hasActed: true }))).toBe(true);
  });

  it('counts movement as spent when an unmoved hero is boxed in', () => {
    const boxed = boxedIn(), reach = previewMovement(boxed, base.active.id, base.catalog);
    expect(reach.ok && reach.cells.map(cell => cell.cost)).toEqual([0]);
    expect(movementLeft(session({}, boxed))).toBe(false);
    expect(turnSpent(session({}, boxed))).toBe(false);
    const spent = session({ hasActed: true }, boxed);
    expect(turnSpent(spent)).toBe(true);
    expect(waitPrompt(spent)).toBeNull();
  });

  it('is never spent outside the player phase', () => {
    const spent = session({ hasMoved: true, hasActed: true });
    expect(spent.prepare({ type: 'endTurn', unitId: spent.active.id }).ok).toBe(true);
    expect(spent.confirm()).not.toBeNull();
    expect(spent.phase).toBe('presenting');
    expect(turnSpent(spent)).toBe(false);
    spent.dispose();
    expect(turnSpent(spent)).toBe(false);
  });
});
