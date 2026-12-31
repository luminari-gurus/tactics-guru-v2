import type Phaser from 'phaser';
import { paint } from './skySignals';
import type { BattleEvent } from '../domain/types';

type DoorMarkRole='departure'|'arrival';

/** Render the accepted endpoints only, never a path between them. */
export function dimensionDoorMarks(events:readonly BattleEvent[]) {
  const landed=events.find(event=>event.type==='dimensionDoorLanded');
  return landed ? [{cell:landed.from,role:'departure'},{cell:landed.to,role:'arrival'}] as const : [];
}

export function drawDimensionDoorMark(graphics:Phaser.GameObjects.Graphics,role:DoorMarkRole) {
  for (const [width,color] of [[5,paint.ink],[2,paint.oyster]] as const) {
    graphics.lineStyle(width,color).strokeEllipse(0,0,34,16);
    // Hollow departure, nested arrival. These read without color or motion.
    if (role==='arrival') graphics.strokeEllipse(0,0,24,10);
  }
}
