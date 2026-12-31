import type Phaser from 'phaser';
import { paint } from './skySignals';

/** Stationary, double-stroked horizontal bands. Shape differentiates fog from
 * ice crystals, thorns, and range dots, even without hue or animation. */
export function drawSolidFogMarker(graphics:Phaser.GameObjects.Graphics):void {
  for(const [width,color] of [[5,paint.ink],[2,paint.silver]] as const) {
    graphics.lineStyle(width,color).lineBetween(-7,-8,5,-8).lineBetween(-11,-4,9,-4).lineBetween(-6,0,7,0);
  }
}
