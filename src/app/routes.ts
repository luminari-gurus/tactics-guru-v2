export type AppRoute = 'menu' | 'battle' | 'run' | 'dungeon' | 'map' | 'qbert';
export type EntryIntent = 'continue' | 'new' | 'recovery' | 'ranked-recovery';
export type GameMode = 'battle' | 'run' | 'dungeon';
export interface AppEntry { route: AppRoute; persistent: boolean; tutorial?: true; practice?: string; redirectToMenu?: true }
/** Self-contained so the production preload script uses this exact policy too. */
export function resolveAppEntry(pathname: string, search = '', base = '/'): AppEntry {
  const root = base.replace(/\/+$/, '');
  const path = pathname.replace(/\/+$/, '');
  const params = new URLSearchParams(search);
  const practice = params.get('practice');
  if (practice !== null) {
    return path === root && params.size === 1 && /^[a-z][a-z0-9_]{0,47}$/.test(practice)
      ? { route: 'battle', persistent: false, practice }
      : { route: 'menu', persistent: false, redirectToMenu: true };
  }
  for (const route of ['battle', 'run', 'dungeon', 'map', 'qbert'] as const) {
    if (path === `${root}/${route}`) return { route, persistent: false };
  }
  if (path === root) {
    if (['battle', 'proof', 'content-smoke'].includes(params.get('scene') ?? '')) {
      return { route: 'battle', persistent: false };
    }
    const games = params.getAll('game');
    if (games.length === 1) {
      const [game] = games;
      if (game === 'dungeon' && params.get('tutorial') === '1') return { route: 'dungeon', persistent: true, tutorial: true };
      if (game === 'dungeon') return { route: 'dungeon', persistent: true };
      if ((game === 'battle' || game === 'run') && params.get('entry') === 'new') {
        return { route: game, persistent: false };
      }
    }
  }
  const invalid = path !== root || params.has('game');
  return { route: 'menu', persistent: false, ...(invalid ? { redirectToMenu: true as const } : {}) };
}
/** Routes with an approved collection taxonomy. The transient `/dungeon` testing entry,
 * the menu and the /qbert prototype stay excluded; tutorial practice is not a normal run. */
export function telemetryEligible(entry: AppEntry): entry is AppEntry & { route: 'battle' | 'run' | 'map' | 'dungeon' } {
  return entry.route === 'battle' && !entry.practice || entry.route === 'run' || entry.route === 'map' || entry.route === 'dungeon' && entry.persistent && !entry.tutorial;
}
export function classifyRoute(pathname: string, search = '', base = '/'): AppRoute {
  return resolveAppEntry(pathname, search, base).route;
}
export function routeHref(route: AppRoute, base = '/'): string {
  return `${base.replace(/\/+$/, '')}/${route === 'menu' ? '' : route}`;
}
export function menuGameHref(mode: GameMode, base = '/', intent?: EntryIntent): string {
  return `${routeHref('menu', base)}?game=${mode}${intent ? `&entry=${intent}` : ''}`;
}
export function bestiaryHref(id: string, base = '/') {
  return `${routeHref('menu', base)}#bestiary=${encodeURIComponent(id)}`;
}
export function practiceHref(id: string, base = '/') {
  return `${routeHref('menu', base)}?practice=${encodeURIComponent(id)}`;
}
export function dungeonTutorialHref(base = '/') {
  return menuGameHref('dungeon', base) + '&tutorial=1';
}
export function otherModeHref(mode: 'run' | 'battle' | 'map', base: string): string {
  return mode === 'map' ? routeHref(mode, base) : menuGameHref(mode, base, 'new');
}
/** Remove the dungeon request from history before using it; reloading cannot repeat it.
 * Unknown `entry` values are consumed and ignored so startup is unchanged. */
export function consumeEntryIntent(): EntryIntent | null {
  const url = new URL(location.href), value = url.searchParams.get('entry');
  if (value === null) return null;
  url.searchParams.delete('entry'); history.replaceState(history.state, '', url);
  return value === 'continue' || value === 'new' || value === 'recovery' || value === 'ranked-recovery' ? value : null;
}
