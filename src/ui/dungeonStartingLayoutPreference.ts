import type { FloorDescriptor } from '../domain/dungeon';

export const DUNGEON_STARTING_LAYOUT_KEY = 'tactics-guru:dungeon-starting-layout';

const layouts = {
  'rooms-v1': 'Rooms (default)',
  'sector-graph-v1': 'Sector graph',
  'arena-v1': 'Arena',
} satisfies Record<FloorDescriptor['generator'], string>;

function isStartingLayout(value: string | null): value is FloorDescriptor['generator'] {
  return value !== null && Object.hasOwn(layouts, value);
}

export function readDungeonStartingLayout(): FloorDescriptor['generator'] {
  try {
    const stored = localStorage.getItem(DUNGEON_STARTING_LAYOUT_KEY);
    if (isStartingLayout(stored)) return stored;
  } catch { /* Storage can be unavailable. */ }
  return 'rooms-v1';
}

export function mountDungeonStartingLayoutPreference(parent: HTMLElement): () => void {
  const advanced = document.createElement('details');
  advanced.className = 'dungeon-starting-layout';
  const summary = document.createElement('summary');
  summary.textContent = 'Advanced';
  const label = document.createElement('label');
  label.textContent = 'Starting floor layout ';
  const select = document.createElement('select');
  for (const [id, name] of Object.entries(layouts)) {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = name;
    select.append(option);
  }
  let savedLayout = readDungeonStartingLayout();
  select.value = savedLayout;
  const help = document.createElement('p');
  help.id = 'dungeon-starting-layout-help';
  help.textContent = 'Applies to Floor 1 of new local dungeons. Ranked dungeons use their prescribed layouts.';
  select.setAttribute('aria-describedby', help.id);
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const onStorage = (event: StorageEvent) => {
    if (event.key !== DUNGEON_STARTING_LAYOUT_KEY && event.key !== null) return;
    try {
      if (event.storageArea !== localStorage) return;
    } catch { return; }
    savedLayout = readDungeonStartingLayout();
    select.value = savedLayout;
  };
  select.addEventListener('change', () => {
    try {
      if (!isStartingLayout(select.value)) {
        select.value = savedLayout;
        return;
      }
      localStorage.setItem(DUNGEON_STARTING_LAYOUT_KEY, select.value);
      savedLayout = select.value;
      status.textContent = '';
    } catch {
      select.value = savedLayout;
      status.textContent = 'This browser could not save the starting floor layout.';
    }
  });
  label.append(select);
  advanced.append(summary, label, help, status);
  parent.append(advanced);
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
