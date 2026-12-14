import type { BattleSession } from '../../src/app/BattleSession';
import type { CellPosition } from '../../src/content/types';
import type { Action } from '../../src/ui/battleActions';
import { renderBattleTargetInfo } from '../../src/ui/hud';
import { syntheticPartyDom } from './syntheticPartyDom';

export function hudTargetInfo(session:BattleSession, cell:CellPosition) {
  const {body,document}=syntheticPartyDom();
  const info=document.createElement('p'), inspect=document.createElement('button');
  info.id='battle-target-info';
  inspect.id='battle-inspect-target';
  body.append(info,inspect);
  const render=(action:Action|null)=>renderBattleTargetInfo(body as unknown as HTMLElement,session,action,cell,'rail');
  return {info,inspect,render};
}
