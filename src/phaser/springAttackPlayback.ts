import type { Presentation } from '../app/BattleSession';
import type { BattleState } from '../domain/types';

type Frame=Pick<Presentation,'before'|'after'|'events'>;
type Playback={done:Promise<void>;cancel:()=>void};

/** View-only snapshots derived from the single accepted result, never redispatched. */
export function springAttackFrames({before,after,events}:Frame):readonly Frame[] {
  const inbound=events[0];
  const outboundIndex=events.at(-1)?.type==='battleEnded' ? events.length-2 : events.length-1;
  const outbound=events[outboundIndex], use=events[1], roll=events[2];
  if (inbound?.type!=='moved' || outbound?.type!=='moved' || outboundIndex<3 ||
      use?.type!=='abilityUsed' || use.abilityId!=='ability:basic_attack' || roll?.type!=='attackRolled' ||
      use.unitId!==inbound.unitId || roll.unitId!==inbound.unitId || outbound.unitId!==inbound.unitId ||
      inbound.path.length<2 || outbound.path.length<2) return [];
  const cell=inbound.path.at(-1)!;
  if (outbound.path[0].x!==cell.x || outbound.path[0].y!==cell.y) return [];
  const atApproach=(state:BattleState):BattleState=>({...state,
    units:state.units.map(unit=>unit.id===inbound.unitId?{...unit,cell}:unit)});
  const approached=atApproach(before), struck={...atApproach(after),outcome:before.outcome};
  return [
    {before,after:approached,events:[inbound]},
    {before:approached,after:struck,events:events.slice(1,outboundIndex)},
    {before:struck,after,events:events.slice(outboundIndex)},
  ];
}

/** Only one renderer tween is active. Cancel skips all remaining frames. */
export function playSpringAttack(frames:readonly Frame[], animate:(frame:Frame,index:number)=>Playback,
  mayContinue:()=>boolean):Playback {
  let cancelled=false,current:Playback|undefined;
  const done=(async()=>{
    for (const [index,frame] of frames.entries()) {
      if (cancelled || !mayContinue()) break;
      current=animate(frame,index);
      await current.done;
      current=undefined;
    }
  })();
  return {done,cancel:()=>{if(cancelled)return;cancelled=true;current?.cancel();}};
}
