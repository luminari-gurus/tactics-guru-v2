import { expect, type Page } from '@playwright/test';
import type { DungeonState } from '../../src/domain/dungeon';
import { encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { neighbors, poiCell } from '../../src/domain/exploration';
import { armedTrapAt, clearedDungeonSlots, floorMap } from '../../src/domain/dungeon';
import { dungeonContactDetour } from './dungeonFixtures';
import { DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
// The outcome clip can take up to seven seconds after the final combat animation.
export const DUNGEON_OUTCOME_TIMEOUT_MS = 12_000;

// Most accepted steps publish on the next frame. Back off if storage or combat takes longer.
const dungeonStepPoll = { intervals: [16, 32, 64, 100, 250, 500, 1000] };

export async function openDungeonWithStorage(page: Page, entries: Record<string, string>, url = './?game=dungeon') {
 await page.addInitScript(({ values, marker }) => {
  // Reload and recovery must read the checkpoint written by the application.
  if (window !== window.top || sessionStorage.getItem(marker)) return;
  for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  sessionStorage.setItem(marker, '1');
 }, { values: entries, marker: `test:dungeon-fixture:${crypto.randomUUID()}` });
 await page.goto(url);
}
export async function openSavedDungeon(page: Page, state: DungeonState, url?: string) {
 const saved = encodeDungeon(state);
 if (!saved.ok) throw Error(saved.reason);
 await openDungeonWithStorage(page, { [DUNGEON_KEYS.primary]: saved.text }, url);
 await expectDungeonResumed(page);
}
export async function dungeonSnapshot(page: Page): Promise<DungeonState> { return JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!); }
/** Steps and confirms apply asynchronously; return the first snapshot with a new dungeon or a newer
 * (or exactly `expected`) revision. */
export async function acceptedDungeonSnapshot(page: Page, before: Pick<DungeonState, 'id' | 'revision'> | null, expected?: number): Promise<DungeonState> {
  let accepted: DungeonState | null = null;
  await expect.poll(async () => {
    const s = await dungeonSnapshot(page);
    const ok = !!s && (!before || s.id !== before.id || (expected === undefined ? s.revision > before.revision : s.revision === expected));
    if (ok) accepted = s;
    return ok;
  }, dungeonStepPoll).toBe(true);
  return accepted!;
}
/** Drain storage writes queued behind the dungeon save lock before asserting that nothing changed. */
export async function settledDungeonSnapshot(page: Page): Promise<DungeonState> {
  await page.evaluate(key => navigator.locks.request(key, () => {}), DUNGEON_KEYS.primary);
  return dungeonSnapshot(page);
}
/** Lifecycle checkpoints (reload, blur, the playtime tick) can advance `stats.activeMs` without changing
 * dungeon progress; every other field, including the rest of the stats receipt, must match. */
export function expectSameProgress(actual: DungeonState, expected: DungeonState) {
  expect({
    ...actual,
    stats: actual.stats ? { ...actual.stats, activeMs: expected.stats?.activeMs } : undefined,
  }).toEqual(expected);
  expect(actual.stats?.activeMs ?? 0).toBeGreaterThanOrEqual(expected.stats?.activeMs ?? 0);
}
export async function expectDungeonResumed(page: Page) {
  await expect(page.locator('#dungeon-screen')).toHaveAttribute('data-boot', 'ready', { timeout: 60_000 });
  await expect(page.locator('#game')).toHaveAttribute('data-dungeon-snapshot', /"id":/);
}
export async function openDungeonInventory(page: Page) {
  const summary = page.locator('#dungeon-inventory-summary');
  await expect(summary).toBeVisible();
  if (await page.locator('#dungeon-inventory').getAttribute('open') === null) await summary.click();
}
export async function confirmDungeonContact(page: Page, touch = false, title = 'Enter encounter?') {
  const confirm = page.getByRole('dialog', { name: title }).getByRole('button', { name: 'Confirm', exact: true });
  if (touch) await confirm.tap();
  else await confirm.click();
}

export async function walkDungeon(page: Page, target?: number, mode: 'keyboard'|'touch'|'pointer' = 'keyboard') {
  // The screen is also visible while New Dungeon still owns the dormant snapshot.
  await expect(page.locator('#dungeon-map')).toBeVisible();
  const initial=await dungeonSnapshot(page), floor=initial.floors[initial.depth-1];
  const targetPoi=target===undefined ? undefined : floor.exploration.pois.find(p=>poiCell(p,floor.descriptor.size ?? 20)===target&&!clearedDungeonSlots(floor).includes(p.encounterSlot));
  const path:number[]=[];
  const seen=new Set<string>();let detour:number[]=[];
  let current = initial;
  for(let attempt=0;attempt<400;attempt++) {
    const s=current, f=s.floors[s.depth-1];
    if(s.depth!==initial.depth||s.phase!=='ready')return path;
    const width=f.descriptor.size ?? 20;
    const live=f.exploration.pois.filter(p=>!clearedDungeonSlots(f).includes(p.encounterSlot));
    // Match the pure journey's bounded interception when a same-speed enemy
    // circles the greedy route. Every planned step still uses real input below.
    const geometry=`${f.position}:${live.map(p=>`${p.encounterSlot}@${poiCell(p,width)}`).join(',')}`;
    const repeated=seen.has(geometry);if(repeated)seen.clear();seen.add(geometry);
    if(target===undefined&&repeated&&!detour.length)detour=dungeonContactDetour(s);
    let destination=targetPoi ? poiCell(f.exploration.pois.find(p=>p.id===targetPoi.id)!,width) : target;
    if(f.position===destination)return path;
    const blocked=new Set(live.filter(p=>p.id!==targetPoi?.id).map(p=>poiCell(p,width)));
    // Entering an available stair changes floors, so only route through the requested stair.
    for(const stair of [...(s.depth>1?[f.descriptor.upstairs]:[]),...(f.completed===3?[f.descriptor.downstairs]:[])])if(stair!==destination)blocked.add(stair);
    const map=floorMap(f.descriptor), previous=new Map<number,number>(), queue=[f.position];previous.set(f.position,-1);
    for(let i=0;i<queue.length&&(destination===undefined||!previous.has(destination));i++)for(const n of neighbors(queue[i],width,map.height))if(map.cells[n]&&!previous.has(n)){
      if(blocked.has(n)){if(target===undefined&&live.some(p=>poiCell(p,width)===n)){previous.set(n,queue[i]);destination=n;break;}continue;}
      previous.set(n,queue[i]);queue.push(n);
    }
    // A moving enemy can temporarily block the only route. Take a safe step to
    // advance the simulation, then plan again against the new positions.
    let n: number;
    if(destination===undefined||!previous.has(destination)) {
      const choices=neighbors(f.position,width,map.height).filter(cell=>map.cells[cell]&&!blocked.has(cell));
      if(!choices.length)throw Error('No safe step toward fixture destination');
      n=choices[attempt%choices.length];
    } else { n=destination;while(previous.get(n)!==f.position)n=previous.get(n)!; }
    n=detour.shift()??n;
    const delta=n-f.position,name=delta===-width?'north':delta===width?'south':delta===1?'east':'west';

    if(mode==='keyboard'){await page.locator('#dungeon-map').focus();await page.keyboard.press(delta===-width?'ArrowUp':delta===width?'ArrowDown':delta===1?'ArrowRight':'ArrowLeft');}
    else if(mode==='touch')await page.locator(`#dungeon-step-${name}`).tap();
    else await page.locator(`#dungeon-map [data-cell="${n}"]`).click();
    const contact = live.find(poi => poiCell(poi, width) === n);
    if (contact) await confirmDungeonContact(page, mode === 'touch');
    else if (armedTrapAt(f, n)) await confirmDungeonContact(page, mode === 'touch', 'Step on the trap?');
    // Encounter contact interrupts the attempted step. Wait for the accepted
    // boundary without treating the destination as a completed exploration move.
    await expect.poll(async () => {
      current=await dungeonSnapshot(page);
      return current.floors[s.depth-1].position===n || (current.phase==='battle' &&
        current.encounterEntry?.origin===f.position && current.encounterEntry.contact===n);
    }, dungeonStepPoll).toBe(true);
    path.push(n);
    if(current.phase==='battle') {
      expect(current.floors[s.depth-1].position).toBe(f.position);
      expect(current.encounterEntry).toEqual({origin:f.position,contact:n,slot:contact?.encounterSlot});
      return path;
    }
  }
  throw Error('Could not reach moving encounter within 400 steps');
}

/** Match the legal witness policy: explicitly collect the new encounter's pile before preparation. */
export async function collectDungeonEncounterLoot(page: Page, entry: DungeonState, mode: 'keyboard'|'touch'|'pointer') {
  const state=await dungeonSnapshot(page),cell=entry.encounterEntry?.contact;
  if(state.phase!=='ready'||cell===undefined||state.depth!==entry.depth)return;
  const floor=state.floors[state.depth-1];
  if(!floor.loot?.some(item=>item.cell===cell&&item.remaining))return;
  // An available staircase is a separate, deliberate traversal decision.
  if(state.depth>1&&cell===floor.descriptor.upstairs||floor.completed===3&&cell===floor.descriptor.downstairs)return;
  await expect(page.locator('#dungeon-map')).toBeVisible({ timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
  await walkDungeon(page,cell,mode);
}

/** Arrival is inert: leave the staircase and enter it again through normal input. */
export async function reenterDungeonStair(page: Page, direction: 'ascend'|'descend', mode: 'keyboard'|'touch'|'pointer' = 'keyboard') {
  const s=await dungeonSnapshot(page),f=s.floors[s.depth-1],map=floorMap(f.descriptor);
  const width=map.width;
  const stair=direction==='ascend'?f.descriptor.upstairs:f.descriptor.downstairs;
  expect(f.position).toBe(stair);
  const adjacent=neighbors(stair,width,map.height).find(n=>map.cells[n]&&!f.exploration.pois.some(p=>poiCell(p,width)===n));
  if(adjacent===undefined)throw Error('No safe staircase exit');
  await walkDungeon(page,adjacent,mode);expect((await dungeonSnapshot(page)).depth).toBe(s.depth);
  await walkDungeon(page,stair,mode);
}
