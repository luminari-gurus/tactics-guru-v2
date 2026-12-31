import type Phaser from 'phaser';
import { projectTile, TILE_HEIGHT, tileDepth } from '../geometry/iso';
import type { View } from '../geometry/picking';
import type { Landscape } from './skyBelow';
import type { MapRecord } from '../content/types';

const clamp = (n: number) => Math.max(0, Math.min(1, n));

// The clock only advances while the board is at rest. This is a visual
// sequence, independent of initiative, combat random draws and save data.
export function showerLight(seconds: number) {
  const t = seconds % 36;
  const ease = (n: number) => { const x = clamp(n); return x*x*(3-2*x); };
  return {
    rain: 1 - ease((t-7)/5) + ease((t-30)/6),
    sun: ease((t-8)/6) - ease((t-25)/10),
    gust: ease((t-6)/3) - ease((t-10)/4),
  };
}

// The distant plane is always behind playable cells. No emitter, physics
// bodies or random draws. A given time produces the same shapes after reload.
function drawAir(g: Phaser.GameObjects.Graphics, region: Landscape, time: number, width: number, height: number) {
  const phase = (time%9)/9;
  switch (region) {
    case 'underdeep-caverns':
      for (let i=0; i<6; i++) {
        const t = (time/4 + i*.61)%1, x = width*(.08+i*.17), y = height*t*t;
        const flash = Math.max(0,Math.cos(t*4*Math.PI));
        g.lineStyle(1.6,0xfff6cd,.1+.72*flash).lineBetween(x,y,x,y+3+t*12);
      }
      break;
    case 'wetlands':
    case 'graveyard':
      for (let i=0; i<8; i++) {
        const x = ((time*.026+i*.131)%1*1.6-.3)*width;
        const y = height*(.27+i*.1)+Math.sin(time*.6+i)*7;
        g.fillStyle(0xeee8dc,.09).fillEllipse(x,y,width*.48,region==='graveyard'?19:5);
      }
      break;
    case 'storm-coast':
    case 'ember-wastes':
    case 'winter-tundra':
    case 'desert': {
      const snow = region==='winter-tundra', sea = region==='storm-coast', ash = region==='ember-wastes';
      for (let i=0; i<40; i++) {
        const t = (time*(.17 + i%5*.019)+i*.641)%1;
        const x = width*((i*.723+t*(ash ? .04 : .18))%1);
        const y = height*((i*.433)%1);
        const arc = 4*t*(1-t);
        if (sea || ash) {
          const lift = sea ? arc*84*Math.max(0,Math.sin(time*1.3)) : arc*62;
          g.fillStyle(ash?0x302321:0xe3ebe5,.55*arc).fillCircle(x,y-lift,.8+i%3);
        } else if (snow) {
          g.fillStyle(0xf5f4ee,.68*arc).fillCircle(x,(y+t*height)%height,1+i%3*.7);
        } else {
          g.lineStyle(1,0xf4d8ac,.48*arc).lineBetween(x,y-arc*10,x+12+i%27,y-arc*10-2);
        }
      }
      break;
    }
    case 'forest':
    case 'grassland':
      for (let i=0; i<14; i++) {
        const t = (time*.12+i*.731)%1;
        const x = t*width, y = height*((i*.35+t*.3)%1)+Math.sin(t*16+i)*14;
        const turn = Math.cos(20*t)*3;
        g.fillStyle(turn>0?0xf4efd2:0x504838,.6).fillTriangle(x,y+turn,x+9,y,x,y-turn);
      }
      break;
    case 'quarry':
    case 'shattered-citadel': {
      const x = (phase*1.5-.3)*width, broad = region==='shattered-citadel';
      g.lineStyle(broad?28:3,0x30231e,.14).lineBetween(x,0,x+height*.4,height);
      break;
    }
  }
}

export function landscapeWeather(region: Landscape, root: Phaser.GameObjects.Container, map: MapRecord, distance: Phaser.GameObjects.Image,
  surfaces: readonly {image: Phaser.GameObjects.Image; tile: {x:number; y:number; terrain?:string}}[], reduced: MediaQueryList) {
  const scene = root.scene;
  // Behind the opaque board and its supports, with no input listeners.
  const rain = scene.add.graphics().setDepth(-1);
  const aqueduct = region === 'valley';
  const opacity = aqueduct || region === 'desert' ? 1 : .65;
  const washes = aqueduct || region === 'wetlands';
  const ground = surfaces.filter(({tile}) => {
    switch (region) {
      case 'grassland': case 'forest': return tile.terrain === 'grass';
      case 'quarry': case 'desert': return tile.terrain === 'sand';
      case 'storm-coast': case 'wetlands': return tile.terrain === 'water';
      case 'winter-tundra': return tile.terrain === 'snow' || tile.terrain === 'ice';
      case 'ember-wastes': return tile.terrain === 'ash';
      case 'underdeep-caverns': return tile.terrain === 'crystal';
      case 'graveyard': case 'shattered-citadel': return tile.terrain === 'stone';
      case 'valley': return true;
    }
  });
  const spray = scene.add.graphics().setDepth(-.5);
  root.add(spray);
  const water = map.cells.filter(tile => washes && tile.terrainId === 'water').map(tile => {
    const layer = scene.add.graphics().setDepth(tileDepth(tile, map.height, 1.5));
    const p = projectTile(tile);
    root.add(layer.setPosition(p.x,p.y));
    return layer;
  });
  const button = document.createElement('button');
  button.id = 'battle-weather';
  button.type = 'button';
  let enabled = true;
  let time = 0, previous = 0;
  const moving = () => enabled && !reduced.matches;
  function reset() {
    rain.clear();
    spray.clear();
    water.forEach(r => r.clear());
    ground.forEach(({image}) => image.clearTint());
    distance.clearTint().setAlpha(opacity).setPosition(scene.scale.width / 2,scene.scale.height / 2);
    button.setAttribute('aria-pressed', String(moving()));
    button.disabled = reduced.matches;
    const name = region === 'desert' ? 'Sand drift' : 'Weather';
    button.textContent = name + (reduced.matches ? ' still · Reduced motion' : moving() ? ' on' : ' still');
    previous = 0;
  }
  button.onclick = () => { enabled = !enabled; reset(); };
  scene.events.once('shutdown', () => button.remove());
  reset();

  function update(now: number, view: View, idle: boolean, focused: boolean) {
    if (reduced.matches !== button.disabled) reset();
    if (!moving() || !idle || document.hidden) { previous = 0; return; }
    // Slow light and distant rain only need 24 samples per second. Drop
    // suspended time rather than trying to catch up on the first frame back.
    const elapsed = previous ? now - previous : 0;
    if (previous && elapsed >= 0 && elapsed < 1000/24) return;
    previous = now;
    if (elapsed > 0 && elapsed < 250) time += elapsed / 1000;
    const {width, height} = scene.scale;
    const {rain: amount, sun, gust} = showerLight(time);
    const dx = view.x - width / 2;
    const dy = view.y + map.height * TILE_HEIGHT / 2 * view.scale - height / 2;
    distance.setPosition(width/2 + Math.tanh(dx / width) * width * .05,
      height/2 + Math.tanh(dy / height) * height * .05);
    if (!aqueduct) {
      rain.clear();
      if (!focused) drawAir(rain,region,time,width,height);
      for (const {image,tile} of ground) {
        // Follow a front through matching material without crossing rock or hazards.
        const front = ((tile.x*.06 + tile.y*.025 - time/9) % 1 + 1) % 1;
        const light = Math.max(0, 1 - Math.abs(front-.5) * (tile.terrain === 'ice' ? 28 : 7));
        const shade = Math.round(light * (region === 'quarry' || region === 'shattered-citadel' ? 38 : 19));
        image.setTint(0xffffff - 0x010101*shade);
      }
      for (const [i,ring] of water.entries()) {
        const age = (time*.6 + i*.37)%1;
        ring.clear();
        if (!focused) ring.lineStyle(1,0xf3eaca,.82*(1-age)).strokeEllipse(0,0,age*47,age*19);
      }
      return;
    }
    distance.setAlpha(.74 + sun * .26);
    const shadow = 1-sun;
    distance.setTint(0xffffff - 0x010000*Math.round(42*shadow) - 0x000100*Math.round(20*shadow));
    // Reflected light reaches the pool first. The opening travels across
    // successive courses of stone and meadow, never flashing a single cell.
    for (const {image,tile} of ground) {
      const delay = tile.terrain === 'water' ? 0 : .24 + tile.x*.036 + tile.y*.015;
      const shade = 1 - clamp(sun * 2 - delay);
      image.setTint(0xffffff - 0x010000*Math.round(55*shade) - 0x000100*Math.round(38*shade) - Math.round(20*shade));
    }

    rain.clear();
    if (amount > 0) {
      for (let i=1; i<=80; i++) {
        const speed = 230 + i % 7 * 47;
        const y = (i*163 + time*speed) % (height + 25) - 18;
        const x = (i*313 + y*.22) % (width+16);
        rain.lineStyle(i%3 ? 1 : 1.5, 0xfff9ec, amount*(i%3 ? .42 : .75))
          .lineBetween(x,y,x+speed*.008,y+speed*.036);
      }
    }
    for (const [i, ring] of water.entries()) {
      const age = (time*1.3+i*.37)%1;
      ring.clear();
      if (!focused && amount > 0) ring.lineStyle(1,0xfff9ec,(1-age)*amount*.85)
        .strokeEllipse(i%2 ? -7 : 6,0,3+age*29,2+age*13);
    }
    spray.clear();
    if (focused) return;
    const edge = map.height*TILE_HEIGHT - TILE_HEIGHT/2;
    for (let i=0; i<34; i++) {
      const t = (time*.8 + i*.618)%1;
      const x = -384 + Math.sin(i*31)*22 + 48*t*t;
      const y = edge+x/2+28+154*t*t - 38*gust*t;
      spray.fillStyle(0xfffdee, (.55-t*.5)*(.35+.65*amount)).fillCircle(x,y,1+i%3);
    }
    // Leaves first fall, then roll silver side up through the rising mist.
    for (let i=0; i<3; i++) {
      const t = (time%36 - 6 - i*.58)/4;
      if (t<0 || t>1) continue;
      const x = -401 + t*115 + Math.sin(t*9+i)*15;
      const y = edge+x/2+45 + Math.sin(t*Math.PI)*92;
      const curl = Math.cos(t*9+i)*4;
      spray.fillStyle(t<.48 ? 0xb39c59 : 0xfffdee, gust)
        .fillTriangle(x-9,y+curl,x+1,y-3,x+10,y-curl)
        .fillStyle(0x909781,gust).fillTriangle(x-9,y+curl,x+2,y+3,x+10,y-curl);
    }
  }
  return { button, update, reset };
}
