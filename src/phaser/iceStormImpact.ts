import type Phaser from 'phaser';
import { paint } from './skySignals';
import type { BattleEvent } from '../domain/types';
import { tileFaces } from '../geometry/iso';

export function iceStormImpactCells(events:readonly BattleEvent[]) {
  return events.find(event=>event.type==='iceStormBurst')?.cells ?? [];
}

export function coneOfColdImpactCells(events:readonly BattleEvent[]) {
  return events.find(event=>event.type==='coneOfColdBurst')?.cells ?? [];
}

// Double-stroked crystal cross, distinct in shape from Spike Growth's thorns.
// Keeps a pale core legible on both snowy and dark ground.
export function drawIceStormMark(graphics:Phaser.GameObjects.Graphics, y=0):void {
  for(const [width,color] of [[5,paint.ink],[2,paint.oyster]] as const) {
    graphics.lineStyle(width,color).lineBetween(-8,y,8,y).lineBetween(-5,y-5,5,y+5).lineBetween(-5,y+5,5,y-5);
  }
}

const rim=tileFaces({x:0,y:0,elevation:0}).top.map(({x,y})=>({x:x*0.86,y:y*0.86}));

export function drawIceStormImpact(graphics:Phaser.GameObjects.Graphics):void {
  graphics.beginPath().moveTo(rim[0].x,rim[0].y);
  for(const {x,y} of rim.slice(1))graphics.lineTo(x,y);
  graphics.closePath().fillStyle(paint.silver,0.42).fillPath()
    .lineStyle(4,paint.ink).strokePath().lineStyle(2,paint.oyster).strokePath();
  drawIceStormMark(graphics);
}
