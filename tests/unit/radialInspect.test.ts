import { expect, it, vi } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { BattleRadial } from '../../src/ui/battleRadial';
import { BattleSelection, classifyCell } from '../../src/ui/battleSelection';
import { displayName } from '../../src/ui/hud';
import { abilitySession } from '../helpers/abilityCatalog';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';

function fixture() {
  const { catalog, state } = abilitySession('fighter');
  const [defeated, enemy] = state.units.filter(unit => unit.side === 'enemy');
  const ally = state.units.find(unit => unit.defId === 'mage')!;
  const empty = { x: 0, y: 1 };
  const units = state.units.map(unit => unit === defeated ? { ...unit, hp: 0 } : unit);
  const session = new BattleSession(catalog, { ...state, units }, state.seed);
  return { session, defeated, enemy, ally, empty };
}

it('keeps defeated cells empty for actions and names the active unit as the Inspect fallback', () => {
  const { session, defeated, empty, enemy, ally } = fixture();
  const selection = new BattleSelection(session);
  for (const cell of [defeated.cell, empty]) {
    expect(classifyCell(session, cell)).toBe('empty');
    expect(selection.defaultSlice(cell)).toBe('move');
    expect(selection.slices(cell).find(view => view.id === 'inspect')).toMatchObject({
      detail: 'Fighter', disabled: false, isDefault: false,
    });
  }
  for (const unit of [session.active, ally, enemy]) {
    expect(selection.slices(unit.cell).find(view => view.id === 'inspect')).toMatchObject({
      detail: displayName(unit.defId), disabled: false, isDefault: unit.side === 'player',
    });
  }
});

// Model the radial scaffold and focus/click events without browser layout.
function mountRadial(selection: BattleSelection, inspect: (id: number) => void) {
  const { document, ElementNode } = syntheticPartyDom();
  class Node extends ElementNode {
    style = {};
    offsetWidth = 0;
    offsetHeight = 0;
    getBoundingClientRect() { return { height: 0 }; }
    override matches(selector: string) {
      if (selector === '[data-slice]') return Boolean(this.dataset.slice);
      if (selector.startsWith('[data-slice=')) return selector === `[data-slice="${this.dataset.slice}"]`;
      return super.matches(selector);
    }
    override set innerHTML(markup: string) {
      for (const [, tag, id, attrs] of markup.matchAll(/<(button|div)[^>]*id="([^"]+)"([^>]*)>/g)) {
        const node = new Node(tag);
        node.id = id;
        const slice = attrs.match(/data-slice="([^"]+)"/)?.[1];
        if (slice) node.dataset.slice = slice;
        node.append(new Node('strong'), new Node('span'));
        this.append(node);
      }
    }
  }
  vi.stubGlobal('document', Object.assign(document, { createElement: (tag: string) => new Node(tag) }));
  vi.stubGlobal('innerWidth', 800);
  vi.stubGlobal('innerHeight', 600);
  return new BattleRadial(selection, { inspect, commit: vi.fn(), preview: vi.fn(), cancel: vi.fn(), plan: vi.fn() });
}

it('keeps the accessible label, hub and inspected ID in sync even on shared tiles', () => {
  const { session, defeated, ally, enemy, empty } = fixture();
  function sharedWith(living: typeof ally) {
    const units = session.state.units.map(unit => unit.id === defeated.id ? { ...unit, cell: living.cell } : unit);
    return new BattleSession(session.catalog, { ...session.state, units }, session.state.seed);
  }
  for (const [battle, cell, target] of [
    [session, defeated.cell, session.active],
    [session, empty, session.active],
    [sharedWith(ally), ally.cell, ally],
    [sharedWith(enemy), enemy.cell, enemy],
  ] as const) {
    const inspect = vi.fn();
    const selection = new BattleSelection(battle);
    const radial = mountRadial(selection, inspect);
    try {
      radial.show(cell, { mode: 'tap', origin: { x: 200, y: 200 } });
      const button = radial.root.querySelector<HTMLButtonElement>('#battle-radial-inspect')!;
      button.dispatchEvent(new Event('focus'));
      const name = displayName(target.defId);
      expect(button.getAttribute('aria-label')).toBe(`Inspect, ${name}`);
      expect(radial.root.querySelector('#battle-radial-hub')?.querySelector('span')?.textContent).toBe(name);
      expect(selection.message).toBe(name);
      button.dispatchEvent(new Event('click'));
      expect(inspect).toHaveBeenCalledExactlyOnceWith(target.id);
      expect(selection.canConfirm()).toBe(false);
    } finally {
      radial.dispose();
      vi.unstubAllGlobals();
    }
  }
});
