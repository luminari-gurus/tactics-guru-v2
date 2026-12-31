import type Phaser from 'phaser';
import { paint } from './skySignals';
import type { BattleEvent } from '../domain/types';
import { tileFaces, type Point } from '../geometry/iso';

/** Display exactly one resolved footprint, even when no units took damage. */
export function fireballImpactCells(events: readonly BattleEvent[]) {
  return events.find(event => event.type === 'fireballBurst')?.cells ?? [];
}

const rim = tileFaces({x:0,y:0,elevation:0}).top.map(({x,y})=>({x:x*0.88,y:y*0.88}));
const flame = [{x:-8,y:9},{x:-5,y:2},{x:-2,y:5},{x:2,y:-6},{x:5,y:1},{x:8,y:9},{x:0,y:12}];

function trace(graphics: Phaser.GameObjects.Graphics, points: readonly Point[]) {
  graphics.beginPath().moveTo(points[0].x,points[0].y);
  for(const {x,y} of points.slice(1))graphics.lineTo(x,y);
  return graphics.closePath();
}

/** Tile-local resolved flare. The jagged white mark reads independently of color. */
export function drawFireballImpact(graphics: Phaser.GameObjects.Graphics): void {
  trace(graphics,rim).fillStyle(paint.clay,0.37).fillPath()
    .lineStyle(5,paint.ink,0.9).strokePath().lineStyle(2,paint.clay,0.95).strokePath();
  trace(graphics,flame).fillStyle(paint.oxide,0.9).fillPath().lineStyle(2,paint.oyster,1).strokePath();
}

/** Reduced motion keeps the same cue stationary instead of pulsing or fading. */
export function fireballImpactAlpha(progress: number, reducedMotion: boolean): number {
  return reducedMotion ? 1 : 1 - progress * progress;
}
