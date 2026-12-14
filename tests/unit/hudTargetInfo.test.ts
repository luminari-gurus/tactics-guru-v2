import { expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { actionCommand } from '../../src/ui/battleActions';
import { unitLabel } from '../../src/ui/hud';
import { abilitySession } from '../helpers/abilityCatalog';
import { hudTargetInfo } from '../helpers/hudTargetInfo';

function fixture(shared=false) {
  const base=abilitySession('fighter');
  const [enemy, living]=base.state.units.filter(u=>u.side==='enemy');
  const defeated={...enemy,hp:0};
  const units=base.state.units.map(u=>u===enemy?defeated:shared && u===living?{...u,cell:enemy.cell}:u);
  const session=new BattleSession(base.catalog,{...base.state,units},base.state.seed);
  return {session,defeated,living,...hudTargetInfo(session,enemy.cell)};
}

it('allows Move onto a defeated unit and clears prior inspection until the action is cancelled',()=>{
  const {session,defeated,info,inspect,render}=fixture();
  const move={type:'move',unitId:session.active.id,to:defeated.cell} as const;
  expect(session.preview(move).ok).toBe(true);
  render(null);
  expect(info.textContent).toMatch(/^Inspecting: .* · HP 0\/\d+ · Defeated$/);
  expect(inspect.hidden).toBe(false);
  expect(inspect.dataset.unitId).toBe(String(defeated.id));
  render('move');
  expect(info.textContent).toBe('');
  expect(inspect.hidden).toBe(true);
  expect(inspect.dataset.unitId).toBe('');
  render(null);
  expect(info.textContent).toBe('Inspecting: '+unitLabel(session,defeated));
  expect(inspect.hidden).toBe(false);
  expect(session.prepare(move).ok).toBe(true);
  expect(session.confirm()).toBeTruthy();
  expect(session.active.cell).toEqual(defeated.cell);
});

it('does not present a defeated-only cell as a Basic Attack target',()=>{
  const {session,defeated,info,inspect,render}=fixture();
  render('basic');
  expect(info.textContent).toBe('');
  expect(inspect.hidden).toBe(true);
  expect(inspect.dataset.unitId).toBe('');
  expect(actionCommand(session,'basic',defeated.cell)).toBeNull();
});

it.each(['move','basic',null] as const)('prefers the living occupant after a defeated one for %s',action=>{
  const {session,living,info,inspect,render}=fixture(true);
  render(action);
  expect(info.textContent).toBe((action?'Target: ':'Inspecting: ')+unitLabel(session,living));
  expect(inspect.hidden).toBe(false);
  expect(inspect.dataset.unitId).toBe(String(living.id));
});
