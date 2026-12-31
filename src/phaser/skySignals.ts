import type Phaser from 'phaser';
import '../ui/theme/skyBelow.css';

// The same paint feeds both the projected marks and the DOM controls.
export const paint = {
  ink: 0x271f22, oyster: 0xf5efdf, silver: 0xc3cbc2, ash: 0xaba19c,
  oxide: 0x8b3726, clay: 0xf4a58b, lichen: 0xabb28b,
};

export function dressBattle(scene: Phaser.Scene) {
  const body = document.body;
  for (const [name, value] of Object.entries(paint))
    body.style.setProperty('--sky-' + name, '#' + value.toString(16).padStart(6,'0'));
  body.classList.add('sky-battle');
  scene.events.once('shutdown', () => {
    body.classList.remove('sky-battle');
    for (const name of Object.keys(paint)) body.style.removeProperty('--sky-' + name);
  });
}

export function studyLegend(targeting: boolean) {
  return 'Corners mark the actor   /   ' + (targeting
    ? '✓ valid   × unavailable   /   Double edge · selected'
    : 'Ticks · move   /   Line · path   /   •• reach   /   + target   /   Ring · origin');
}

type Brush = Phaser.GameObjects.Graphics;
const {ink, oyster, clay, silver} = paint;
export const studyHealth = (ratio:number) => ratio <= .25 ? clay : ratio <= .5 ? oyster : paint.lichen;

/** Keep the original foot point and game object. A cancelled tween or
 * completed shot returns the actor to the very same idle image. */
export function rangerDraw(actor: Phaser.GameObjects.Image, right: boolean) {
  const {texture, originX, originY, displayWidth, displayHeight, flipX} = actor;
  let last = '';
  return (progress: number) => {
    const frame = progress < .09 ? 'raise' : progress < .18 ? 'draw' : progress < .52 ? 'release' : progress < .74 ? 'raise' : '';
    if (frame === last || !actor.scene) return;
    if (frame) actor.setTexture('sky-draw',frame).setOrigin(.5,.975).setDisplaySize(48,48).setFlipX(right);
    else actor.setTexture(texture.key).setOrigin(originX,originY).setDisplaySize(displayWidth,displayHeight).setFlipX(flipX);
    last = frame;
  };
}

export function drawSide(g: Brush, x: number, y: number, ally: boolean) {
  for (const outer of [true, false]) {
    g.lineStyle(outer ? 4 : 2, outer ? ink : ally ? oyster : clay);
    if (ally) g.beginPath().moveTo(x-14,y+1).lineTo(x-9,y+5).lineTo(x+9,y+5).lineTo(x+14,y+1).strokePath();
    else g.beginPath().moveTo(x-14,y+1).lineTo(x,y+7).lineTo(x+14,y+1).strokePath();
  }
}

/** Keylines hold on both pale sand and dark soil. Leave the body of the tile clear. */
export function drawStudyMark(g: Brush, flags: number) {
  const diamond = (r: number) => g.beginPath().moveTo(-r,0).lineTo(0,-r/2).lineTo(r,0).lineTo(0,r/2).closePath().strokePath();
  g.lineStyle(.7, ink, .38);
  diamond(40);
  const target = flags & 48;
  if (flags & 1) {
    g.fillStyle(oyster,.22).fillTriangle(-40,0,40,0,0,20).fillTriangle(-40,0,40,0,0,-20);
  }
  for (const outer of [true,false]) {
    const line = (colour = oyster, size = 2) => g.lineStyle(size + (outer ? 2 : 0),outer ? ink : colour);
    if (flags & 1) {
      line(silver,1.6).lineBetween(-28,3,-20,7).lineBetween(20,7,28,3);
    }
    if (flags & 2) {
      line(oyster,3);
      for (const s of [-1,1]) {
        g.beginPath().moveTo(s*23,-7).lineTo(s*37,0).lineTo(s*23,7).strokePath();
        g.beginPath().moveTo(-10,s*13).lineTo(0,s*18).lineTo(10,s*13).strokePath();
      }
    }
    if (flags & 4) { line(); diamond(37); }
    if (flags & 8) { line(oyster,3); diamond(30); }
    if (flags & 256) line().strokeEllipse(0,0,18,9);
    if (target) {
      const valid = !!(flags & 16);
      line(valid ? oyster : clay);
      diamond(39);
      if (flags & 64) diamond(29);
      // Keep the glyph outside the HP arc at the front of the tile.
      if (!outer) g.fillStyle(ink).fillCircle(21,0,8);
      line(valid ? oyster : clay, 2.5);
      if (valid) g.beginPath().moveTo(16,0).lineTo(20,4).lineTo(27,-5).strokePath();
      else g.lineBetween(17,-5,26,4).lineBetween(17,4,26,-5);
    } else if (flags & 512) line().lineBetween(-5,12,5,12).lineBetween(0,7,0,17);
    else if (flags & 128) g.fillStyle(outer ? ink : oyster).fillCircle(-4,12,outer?3:1.7).fillCircle(4,12,outer?3:1.7);
    // A threatened ally can also be a healing target. Reserve the left
    // shoulder for danger and the right for availability, even in grayscale.
    if (flags & 1024) {
      if (!outer) g.fillStyle(ink).fillCircle(-21,0,8);
      line(clay).strokeTriangle(-26,5,-16,5,-21,-5);
    }
  }
}
