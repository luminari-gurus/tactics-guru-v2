import { expect, railTest as test } from './helpers/dungeonEntropy';
import { BattleSession } from '../src/app/BattleSession';
import { standaloneCatalog, playerDecision } from './helpers/playerPolicy';
import { tapBoard, readSession } from './helpers/battlePolicy';
import { previewMovement } from '../src/domain/grid';

function witnesses() {
 const session=new BattleSession(standaloneCatalog,'map:forest_ruins',1);
 let shared: typeof session.state | undefined, corpse: typeof session.state | undefined;
 for(let i=0;i<300 && session.state.outcome==='ongoing';i++) {
  const state=session.state;
  if(session.phase==='player') {
   if(state.units.some(u=>u.hp>0 && u.side==='enemy' && state.units.some(d=>d.hp===0 && d.cell.x===u.cell.x && d.cell.y===u.cell.y))) shared ??= state;
   const reach=previewMovement(state,session.active.id,standaloneCatalog);
   if(reach.ok && reach.cells.some(c=>c.cost>0 && state.units.some(u=>u.hp===0 && u.cell.x===c.cell.x && u.cell.y===c.cell.y) && !state.units.some(u=>u.hp>0 && u.cell.x===c.cell.x && u.cell.y===c.cell.y))) corpse ??=state;
  }
  if(shared && corpse) break;
  const command=session.phase==='player'?playerDecision(state):null;
  if(command) session.prepare(command);
  const step=command?session.confirm():session.nextEnemy();
  if(!step)throw Error('Policy failed');
  session.finishPresentation(step.token);
 }
 if(!shared || !corpse) throw Error(`Missing witnesses shared=${shared?.commandCount} corpse=${corpse?.commandCount}`);
 return {shared,corpse};
}
test('defeated occupant in Move', async ({page})=>{
 const {corpse}=witnesses();
 const reach=previewMovement(corpse,corpse.initiative[corpse.activeIndex],standaloneCatalog); if(!reach.ok)throw Error('movement');
 const cell=reach.cells.find(c=>c.cost>0 && corpse.units.some(u=>u.hp===0 && u.cell.x===c.cell.x && u.cell.y===c.cell.y) && !corpse.units.some(u=>u.hp>0 && u.cell.x===c.cell.x && u.cell.y===c.cell.y))!.cell;
 await page.addInitScript(state=>sessionStorage.setItem('test:battle',JSON.stringify(state)),corpse);
 await page.goto('/tests/fixtures/defeated-move/');
 await expect(page.locator('#game')).toHaveAttribute('data-ready','true');
 await page.locator('#battle-move').click();
 await page.locator('#battle-target').selectOption(`${cell.x},${cell.y}`);
 await expect(page.locator('#battle-target-info')).toBeEmpty();
 await page.locator('#battle-cancel').click();
 await expect(page.locator('#battle-target-info')).toContainText('Inspecting:');
 await expect(page.locator('#battle-target-info')).toContainText('Defeated');
 await page.locator('#battle-inspect-target').click();
 await expect(page.getByRole('dialog')).toContainText('Defeated');
 await page.keyboard.press('Escape');
 await expect(page.getByRole('dialog')).toBeHidden();
 await page.locator('#battle-move').click();
 // Clear the retained selection so the board must select the destination anew.
 await tapBoard(page,corpse.units.find(u=>u.id===corpse.initiative[corpse.activeIndex])!.cell);
 await tapBoard(page,cell);
 await expect(page.locator('#battle-target')).toHaveValue(`${cell.x},${cell.y}`);
 await expect(page.locator('#battle-target-info')).toBeEmpty();
 await expect(page.locator('#battle-review')).toBeEnabled();
 await page.locator('#battle-review').click();
 await expect.poll(async()=> (await readSession(page)).state.units.find(u=>u.id===corpse.initiative[corpse.activeIndex])!.cell).toEqual(cell);
});

test('shared cell prefers living occupant', async ({page})=>{
 const {shared}=witnesses();
 const living=shared.units.find(u=>u.hp>0 && u.side==='enemy' && shared.units.some(d=>d.hp===0 && d.cell.x===u.cell.x && d.cell.y===u.cell.y))!;
 await page.addInitScript(state=>sessionStorage.setItem('test:battle',JSON.stringify(state)),shared);
 await page.goto('/tests/fixtures/defeated-move/');
 await expect(page.locator('#game')).toHaveAttribute('data-ready','true');
 await tapBoard(page,living.cell);
 await expect(page.locator('#battle-target-info')).toContainText(`#${living.id}`);
 await expect(page.locator('#battle-target-info')).not.toContainText('Defeated');
});
