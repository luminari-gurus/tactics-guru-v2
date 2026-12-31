import { expect, railTest as test } from './helpers/startupDiagnostics';
import { battleTool, readSession } from './helpers/battlePolicy';
import { walkDungeon } from './helpers/dungeonTraversal';

const fixedSeedTest = test.extend({ pinDungeonSeed: 28 });

for (const backend of ['Web Audio', 'HTML5']) {
  fixedSeedTest(`${backend} dungeon audio loads at the base and plays a committed move`, {
    tag: '@touch-audio',
  }, async ({ page, baseURL }) => {
  // This workload qualifies audio/base delivery, not random-layout pursuit. Use
  // the existing legal Fighter journey's initial floor for deterministic travel.
  if (backend === 'HTML5') await page.addInitScript(() => {
    Object.defineProperty(window, 'AudioContext', { value: undefined });
    Object.defineProperty(window, 'webkitAudioContext', { value: undefined });
  });
  await page.goto('./dungeon');
  const music = page.locator('#dungeon-screen audio');
  await expect(music).toHaveCount(0);
  await page.locator('#dungeon-title').click();
  await expect(page.locator('#dungeon-music-status')).toHaveText('Music playing');
  const src = await music.getAttribute('src');
  expect(new URL(src!,baseURL).pathname.startsWith(new URL(baseURL!).pathname+'audio/music/')).toBe(true);
  const voice = await music.elementHandle();
  await walkDungeon(page, undefined, test.info().project.use.hasTouch ? 'touch' : 'keyboard');
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  expect(await voice!.evaluate(node => (node as HTMLAudioElement).paused && !node.isConnected)).toBe(true);
  const theme = page.locator('#battle-controls audio');
  await expect(page.locator('#battle-music-status')).toHaveText('Music playing');
  // This Forest floor uses a named board with its own theme.
  expect((await readSession(page)).state.mapId).toBe('map:forest_ruins');
  await expect(theme).toHaveAttribute('src',new URL(baseURL!).pathname+'audio/themes/forest-ruins.mp3');
  await expect(theme).toHaveJSProperty('paused',false);
  await expect.poll(() => page.evaluate(() => window.fitDiagnostics().battleAudio!.load)).toBe('ready');
  // HTML5 media needs its own gesture once loaded; Web Audio is already unlocked.
  if (backend === 'HTML5') await (await battleTool(page, '#battle-sound-retry')).click();
  await expect.poll(() => page.evaluate(() => window.fitDiagnostics().battleAudio!.status)).toBe('ready');
  await page.locator('#battle-move').click();
  await page.locator('#battle-target').selectOption({ index: 1 });
  await page.locator('#battle-review').click();
  await expect.poll(() => page.evaluate(() => window.fitDiagnostics().battleAudio!.completed)).toBeGreaterThan(0);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  await page.goto('./');
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await expect(page.getByRole('checkbox',{name:'Battle sound effects'})).toBeChecked();
  await expect(page.getByRole('checkbox',{name:'Music',exact:true})).toBeChecked();
});
}

test('menu public artwork and navigation respect the configured base',async({page,baseURL})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('./');
 const image=page.getByRole('img',{name:'Tactics Guru'});await expect(image).toBeVisible();
 const base=new URL(baseURL!).pathname;
 await page.getByRole('button',{name:'Play music',exact:true}).click();
 await expect(page.locator('#menu-music-status')).toHaveText('Music playing');
 await expect(page.locator('#main-menu audio')).toHaveAttribute('src',base+'audio/themes/menu.mp3');
 for(const image of await page.locator('#main-menu img').all()){
  expect(new URL(await image.getAttribute('src')??'',baseURL).pathname.startsWith(`${base}menu/`)).toBe(true);
  expect(await image.evaluate(node=>(node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
 }
 for(const anchor of await page.locator('.menu-secondary a').all())expect(new URL(await anchor.getAttribute('href')??'',baseURL).pathname.startsWith(base)).toBe(true);
 await page.getByRole('button',{name:'New Game',exact:true}).click();
 await expect(page.locator('#dungeon-map')).toBeVisible();
 await expect(page).toHaveURL(new URL('./?game=dungeon',baseURL!).href);
 await page.getByRole('link',{name:'Main menu',exact:true}).click();
 await expect(page.locator('#main-menu')).toBeVisible();
 await expect(page).toHaveURL(new URL('./',baseURL!).href);
 await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeEnabled();
 expect(errors).toEqual([]);
});
