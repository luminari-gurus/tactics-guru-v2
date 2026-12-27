import { afterEach, expect, it, vi } from 'vitest';
import { mountDungeonStartingLayoutPreference, readDungeonStartingLayout, DUNGEON_STARTING_LAYOUT_KEY as key } from '../../src/ui/dungeonStartingLayoutPreference';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const dom = syntheticPartyDom();
  const values = new Map<string, string>([['unrelated', 'keep']]);
  const storage = { getItem: (name: string) => values.get(name) ?? null,
    setItem: vi.fn((name: string, value: string) => { values.set(name, value); }) };
  const window = new EventTarget();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', window);
  const mount = () => {
    const parent = new dom.ElementNode('div');
    const dispose = mountDungeonStartingLayoutPreference(parent as unknown as HTMLElement);
    const select = parent.querySelector('select')!;
    const status = parent.querySelectorAll('p').find(node => node.getAttribute('role') === 'status')!;
    const change = (value: string) => { select.value = value; select.dispatchEvent(new Event('change')); };
    return { parent, select, status, change, dispose };
  };
  const notify = (eventKey: string | null, storageArea: object = storage) =>
    window.dispatchEvent(Object.assign(new Event('storage'), { key: eventKey, storageArea }));
  return { values, storage, mount, notify };
}

it('sets only the layout preference, restores it on remount, and refuses unknown selections', () => {
  const f = fixture();
  const first = f.mount();
  expect(first.select.options.map(option => [option.value, option.textContent])).toEqual([
    ['rooms-v1', 'Rooms (default)'], ['sector-graph-v1', 'Sector graph'], ['arena-v1', 'Arena'],
  ]);
  expect(first.select.value).toBe('rooms-v1');
  expect(first.select.getAttribute('aria-describedby')).toBe('dungeon-starting-layout-help');
  expect(first.parent.querySelector('#dungeon-starting-layout-help')?.textContent).toContain('new local dungeons');
  first.change('arena-v1');
  expect(readDungeonStartingLayout()).toBe('arena-v1');
  expect(f.storage.setItem.mock.calls).toEqual([[key, 'arena-v1']]);
  expect(f.values.get('unrelated')).toBe('keep');
  first.dispose();
  const second = f.mount();
  expect(second.select.value).toBe('arena-v1');
  second.change('sector-graph-v1');
  expect(readDungeonStartingLayout()).toBe('sector-graph-v1');
  second.change('invented-v1');
  expect(second.select.value).toBe('sector-graph-v1');
  expect(f.storage.setItem.mock.calls).toEqual([[key, 'arena-v1'], [key, 'sector-graph-v1']]);
  second.dispose();
});

it('updates an open component only on relevant local storage events and cleans up the listener', () => {
  const f = fixture();
  const view = f.mount();
  f.values.set(key, 'arena-v1');
  f.notify('unrelated');
  f.notify(key, {});
  expect(view.select.value).toBe('rooms-v1');
  f.notify(key);
  expect(view.select.value).toBe('arena-v1');
  f.values.delete(key);
  f.notify(null);
  expect(view.select.value).toBe('rooms-v1');
  view.dispose();
  f.values.set(key, 'sector-graph-v1');
  f.notify(key);
  expect(view.select.value).toBe('rooms-v1');
  expect(f.storage.setItem).not.toHaveBeenCalled();
});

it('restores the saved selection on a failed write and uses the default for invalid or unavailable storage', () => {
  const f = fixture();
  f.values.set(key, 'arena-v1');
  const view = f.mount();
  f.storage.setItem.mockImplementationOnce(() => { throw Error('quota'); });
  view.change('sector-graph-v1');
  expect(view.select.value).toBe('arena-v1');
  expect(view.status.textContent).toContain('could not save');
  view.change('sector-graph-v1');
  expect(view.status.textContent).toBe('');
  expect(readDungeonStartingLayout()).toBe('sector-graph-v1');
  f.values.set(key, 'unknown');
  expect(readDungeonStartingLayout()).toBe('rooms-v1');
  vi.stubGlobal('localStorage', undefined);
  expect(readDungeonStartingLayout()).toBe('rooms-v1');
  view.dispose();
});
