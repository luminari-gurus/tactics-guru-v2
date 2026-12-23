import { afterEach, describe, expect, it, vi } from 'vitest';
import { practiceHref, bestiaryHref, dungeonTutorialHref, telemetryEligible, classifyRoute, consumeEntryIntent, menuGameHref, otherModeHref, resolveAppEntry, routeHref } from '../../src/app/routes';
afterEach(() => vi.unstubAllGlobals());
describe('base-aware menu routing', () => {
  for (const base of ['/', '/prototype/']) {
    it(`builds the secondary mode destinations at ${base}`, () => {
      expect(otherModeHref('run', base)).toBe(`${base}?game=run&entry=new`);
      expect(otherModeHref('battle', base)).toBe(`${base}?game=battle&entry=new`);
      expect(otherModeHref('map', base)).toBe(`${base}map`);
    });
    it(`isolates a base-aware practice link from regular starts and telemetry at ${base}`, () => {
      const url = new URL(dungeonTutorialHref(base), 'https://test.invalid');
      const practice = resolveAppEntry(url.pathname, url.search, base);
      expect(practice).toEqual({ route: 'dungeon', persistent: true, tutorial: true });
      expect(telemetryEligible(practice)).toBe(false);
      expect(resolveAppEntry(base, '?game=dungeon&entry=new', base)).toEqual({route:'dungeon',persistent:true});
      expect(resolveAppEntry(base + 'dungeon', url.search, base)).toEqual({route:'dungeon',persistent:false});
    });
    it(`keeps supported paths and scene diagnostics at ${base}`, () => {
      expect(classifyRoute(base, '', base)).toBe('menu');
      expect(classifyRoute(base, '?debug=1', base)).toBe('menu');
      for (const scene of ['battle', 'proof', 'content-smoke']) {
        expect(resolveAppEntry(base, `?game=dungeon&scene=${scene}`, base)).toEqual({ route: 'battle', persistent: false });
      }
      expect(classifyRoute(base, '?scene=unknown', base)).toBe('menu');
      for (const route of ['battle', 'run', 'dungeon', 'map', 'qbert'] as const) {
        const href=routeHref(route,base);
        for (const search of ['', '?entry=continue', '?game=dungeon&entry=new', '?scene=proof&game=battle']) {
          expect(resolveAppEntry(href+'/', search,base)).toEqual({route,persistent:false});
        }
      }
      expect(classifyRoute('/unrelated','',base)).toBe('menu');
      expect(routeHref('menu',base)).toBe(base);
    });
    it(`admits only one supported menu game at the base root ${base}`, () => {
      for (const game of ['battle', 'run', 'dungeon'] as const) {
        expect(menuGameHref(game, base, 'new')).toBe(`${base}?game=${game}&entry=new`);
        for (const path of [base, base.replace(/\/$/, '')]) {
          expect(resolveAppEntry(path, `?game=${game}&entry=new`, base)).toEqual({ route: game, persistent: game === 'dungeon' });
        }
      }
      expect(resolveAppEntry(base, '?game=dungeon&entry=continue', base)).toEqual({ route: 'dungeon', persistent: true });
      for (const search of ['?game=battle', '?game=battle&entry=continue', '?game=run',
        '?game=run&entry=recovery', '?game=map', '?game=unknown', '?game=', '?game=battle&game=run', '?game=run&game=run', '?scene=unknown', '?entry=new']) {
        expect(resolveAppEntry(base, search, base)).toEqual({ route: 'menu', persistent: false, ...(search.includes('game=') ? { redirectToMenu: true } : {}) });
      }
      expect(resolveAppEntry(base, '?game=run&entry=new&scene=unknown', base)).toEqual({ route: 'run', persistent: false });
      expect(resolveAppEntry(base, '?game=run&entry=new&scene=unknown&scene=proof', base)).toEqual({ route: 'run', persistent: false });
      expect(resolveAppEntry(base, '?scene=unknown&scene=proof', base)).toEqual({ route: 'menu', persistent: false });
      expect(resolveAppEntry(base, '?game=run&scene=proof&scene=unknown', base)).toEqual({ route: 'battle', persistent: false });
    });
    it.each(['new', 'continue', 'recovery', 'unrecognized'])(`consumes %s once while retaining persistent identity at ${base}`, intent => {
      const location = { href: `https://test.invalid${base}?game=dungeon&entry=${intent}#floor` };
      const history = { state: { preserved: true }, replaceState: vi.fn((_state: unknown, _unused: string, url: URL) => { location.href = String(url); }) };
      vi.stubGlobal('location', location); vi.stubGlobal('history', history);
      const requested = new URL(location.href);
      expect(resolveAppEntry(requested.pathname, requested.search, base)).toEqual({ route: 'dungeon', persistent: true });
      expect(consumeEntryIntent()).toBe(intent === 'unrecognized' ? null : intent);
      expect(location.href).toBe(`https://test.invalid${base}?game=dungeon#floor`);
      expect(history.replaceState.mock.calls[0][0]).toEqual({ preserved: true });
      expect(consumeEntryIntent()).toBeNull();
      expect(history.replaceState).toHaveBeenCalledTimes(1);
      const url = new URL(location.href);
      expect(resolveAppEntry(url.pathname, url.search, base)).toEqual({ route: 'dungeon', persistent: true });
    });
  }
});

it('marks unknown paths for a base-aware menu redirect', () => {
  for (const base of ['/', '/prototype/']) {
    expect(resolveAppEntry(`${base}nonexistent`, '', base)).toEqual({ route: 'menu', persistent: false, redirectToMenu: true });
  }
});

it('replaces an invalid game query with the menu URL before mounting', async () => {
  vi.resetModules();
  const history = { state: { preserved: true }, replaceState: vi.fn() };
  vi.stubGlobal('history', history);
  vi.stubGlobal('location', { pathname: '/', search: '?game=zzz' });

  const { appEntry } = await import('../../src/app/entry');
  expect(appEntry.route).toBe('menu');
  expect(history.replaceState.mock.calls).toEqual([[history.state, '', '/']]);
});

it('keeps Bestiary links base-aware, unscored and separate from every game intent', () => {
  for (const base of ['/', '/prototype/']) {
    const url = new URL(practiceHref('forest_ruins_shaman_v1', base), 'https://test.invalid');
    const entry = resolveAppEntry(url.pathname, url.search, base);
    expect(entry).toEqual({ route: 'battle', persistent: false, practice: 'forest_ruins_shaman_v1' });
    expect(telemetryEligible(entry)).toBe(false);
    expect(bestiaryHref('forest_ruins_shaman_v1', base)).toBe(base + '#bestiary=forest_ruins_shaman_v1');
    for (const query of ['?practice=', '?practice='+'a'.repeat(49), '?practice=../x', '?practice=1',
      '?practice=a&practice=b', '?practice=a&scene=proof', '?practice=a&game=dungeon&entry=new']) {
      expect(resolveAppEntry(base, query, base)).toEqual({ route: 'menu', persistent: false, redirectToMenu: true });
    }
    expect(resolveAppEntry(base + 'battle', '?practice=a', base).route).toBe('menu');
  }
});
