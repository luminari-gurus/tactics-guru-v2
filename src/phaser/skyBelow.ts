import type Phaser from 'phaser';
import { BASE_THICKNESS, TILE_HEIGHT, TILE_WIDTH, projectTile, type Tile, type Point } from '../geometry/iso';
import type { MapRecord } from '../content/types';
import type { BattlefieldSource, GeneratedBattlefieldSource } from '../content/battlefieldTypes';
import { forestShower } from './skyWeather';

type Image = Phaser.GameObjects.Image;
type Picture = {tile: Tile; image: Image};

const art = {
  valley: new URL('./sky/valley.webp', import.meta.url).href,
  desert: new URL('./sky/desert.webp', import.meta.url).href,
  'grassland': new URL('./sky/grassland.webp', import.meta.url).href,
  'wetlands': new URL('./sky/wetlands.webp', import.meta.url).href,
  'underdeep-caverns': new URL('./sky/underdeep-caverns.webp', import.meta.url).href,
  'quarry': new URL('./sky/quarry.webp', import.meta.url).href,
  'graveyard': new URL('./sky/graveyard.webp', import.meta.url).href,
  'ember-wastes': new URL('./sky/ember-wastes.webp', import.meta.url).href,
  'winter-tundra': new URL('./sky/winter-tundra.webp', import.meta.url).href,
  'storm-coast': new URL('./sky/storm-coast.webp', import.meta.url).href,
  'shattered-citadel': new URL('./sky/shattered-citadel.webp', import.meta.url).href,
  pine: new URL('./sky/pine.webp', import.meta.url).href,
  arch: new URL('./sky/arch.webp', import.meta.url).href,
  ground: new URL('./sky/ground.webp', import.meta.url).href,
  draw: new URL('./sky/draw.png', import.meta.url).href,
};

export type Landscape = GeneratedBattlefieldSource['biome'] | 'valley';

// A descriptor takes precedence over an id resembling an authored location.
// The three fixed maps also appear in campaigns predating descriptors.
export function landscapeFor(mapId: string, source?: BattlefieldSource): Landscape | undefined {
  if (source?.kind === 'generated') return source.biome;
  if (mapId === 'map:forest_ruins') return 'valley';
  if (mapId === 'map:woodland_crossing') return 'forest';
  if (mapId === 'map:ruined_approach') return 'shattered-citadel';
}

// Sample the air and the two cliff faces as one material. The actual top
// texture and all walkability, height and occlusion still come from the map.
const cliff = (air:number, left:number, right:number, top:number) => ({air,left,right,top});
const forest = cliff(0xa5a69d,0x908470,0x5e5548,0x777049);
export const pigments = {
  valley: forest, forest,
  desert: cliff(0xc6a886,0xab7145,0x845035,0xd8ab76),
  grassland: cliff(0xc7bda0,0xbbab80,0x776c4a,0xa39b65),
  wetlands: cliff(0xadaea0,0x746b4e,0x443d32,0x72734d),
  'underdeep-caverns': cliff(0x564e48,0x786d5c,0x423c38,0x877d6f),
  quarry: cliff(0xc9a993,0xaf8264,0x76533e,0xbb9b7e),
  graveyard: cliff(0x918580,0x766b61,0x4d4542,0x826d51),
  'ember-wastes': cliff(0x98877b,0x695753,0x3c3233,0x85655a),
  'winter-tundra': cliff(0xc5cfd1,0xabbec9,0x758a97,0xd1d6d1),
  'storm-coast': cliff(0x8a9695,0x726f60,0x413e37,0x978975),
  'shattered-citadel': cliff(0x9c8975,0x97826b,0x594c42,0x9b8a76),
} satisfies Record<Landscape, ReturnType<typeof cliff>>;

// Shear a single front elevation onto the two near edges of the authored
// aqueduct. Every bay covers four cells. Only the art extends below the base.
function arches(root: Phaser.GameObjects.Container, map: MapRecord, source: HTMLImageElement) {
  const scene = root.scene;
  const width = 4 * TILE_WIDTH / 2, rise = 4 * TILE_HEIGHT / 2;
  const height = 260;
  const near = projectTile({x:map.width - 1, y:map.height - 1, elevation:0});
  for (const side of [-1, 1]) {
    const key = 'sky-bay-' + side;
    if (!scene.textures.exists(key)) {
      const sheet = scene.textures.createCanvas(key, width * 3, (height + rise) * 3);
      if (!sheet) return;
      const ctx = sheet.getContext();
      ctx.scale(3, 3);
      ctx.transform(1, -side * rise / width, 0, 1, 0, side === 1 ? rise : 0);
      ctx.drawImage(source, 0, 0, width, height);
      ctx.globalCompositeOperation = 'source-atop';
      const shade = ctx.createLinearGradient(0, 0, 0, height);
      shade.addColorStop(0, '#201b1b99');
      shade.addColorStop(.12, side === 1 ? '#211e20a8' : '#493a311a');
      shade.addColorStop(1, '#484447c0');
      ctx.fillStyle = shade;
      ctx.fillRect(0, 0, width, height);
      ctx.globalCompositeOperation = 'destination-in';
      const fade = ctx.createLinearGradient(0, height * .45, 0, height);
      fade.addColorStop(0, '#fff');
      fade.addColorStop(1, 'transparent');
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, width, height);
      sheet.refresh();
    }
    for (let bay = 0; bay < map.width / 4; bay++) {
      const x = (side === 1 ? bay : -bay - 1) * width;
      const y = near.y + TILE_HEIGHT / 2 + BASE_THICKNESS - (bay + 1) * rise - 2;
      root.add(scene.add.image(x, y, key).setOrigin(0).setDisplaySize(width + .6, height + rise).setDepth(-1));
    }
  }
}

function paintGround(texture: Phaser.Textures.Texture, surfaces: Picture[]) {
  // Adjacent cells sample adjacent squares instead of stamping the same
  // flower or puddle 144 times. Each quadrant is three cells on a side.
  const offsets: Record<string, number> = { grass: 0, stone: 3, water: 18, grass_path: 21 };
  for (const { tile, image } of surfaces) {
    const start = offsets[tile.terrain ?? ''];
    if (start === undefined) continue;
    const index = start + (tile.x % 3) + 6 * (tile.y % 3);
    const frame = String(index);
    if (!texture.has(frame)) texture.add(frame, 0, (index % 6) * 128 + 1, Math.floor(index / 6) * 128 + 1, 126, 126);
    image.setTexture(texture.key, frame).setDisplaySize(TILE_WIDTH / Math.SQRT2, TILE_WIDTH / Math.SQRT2);
  }
}

export function mountLandscape(root: Phaser.GameObjects.Container, map: MapRecord, region: Landscape | undefined,
  surfaces: Picture[], trees: Picture[], reduced: MediaQueryList) {
  const scene = root.scene;
  // Never put discretionary art on the critical content-loader path. A lost
  // request leaves the ordinary playable surface and all picking intact.
  function load(name: keyof typeof art, ready: (texture: Phaser.Textures.Texture) => void) {
    const key = 'sky-' + name;
    if (scene.textures.exists(key)) return ready(scene.textures.get(key));
    const source = new Image();
    source.onload = () => {
      if (!root.scene) return;
      const texture = scene.textures.addImage(key, source);
      if (texture) ready(texture);
    };
    source.src = art[name];
  }
  if (!reduced.matches && map.spawns.some(unit => unit.unitId === 'ranger')) {
    load('draw', texture => {
      if (!texture.has('raise')) ['raise','draw','release'].forEach((name,i) => texture.add(name,0,i*80,0,80,80));
    });
  }
  if (!region) return;
  const palette = pigments[region];
  const base = scene.add.graphics().setDepth(-3);
  const distance = scene.add.image(0, 0, '__WHITE').setVisible(false).setDepth(-2);
  const fit = () => {
    const {width, height} = scene.scale;
    base.clear().fillStyle(palette.air).fillRect(0, 0, width, height);
    const bleed = region === 'valley' ? 1.11 : 1;
    distance.setPosition(width / 2, height / 2).setScale(bleed * Math.max(width / distance.width, height / distance.height));
  };
  load(region === 'forest' ? 'valley' : region, texture => {
    distance.setTexture(texture.key).setVisible(true);
    if (region !== 'valley' && region !== 'desert') distance.setAlpha(.65);
    fit();
  });
  if (region === 'valley') {
    load('arch', texture => {
      arches(root, map, texture.getSourceImage() as HTMLImageElement);
      root.sort('depth');
    });
  }
  if (region === 'valley' || region === 'forest' || region === 'shattered-citadel')
    load('ground', texture => paintGround(texture, surfaces));
  if (trees.length) {
    load('pine', texture => {
      if (!texture.has('crown')) texture.add('crown', 0, 0, 0, 220, 230);
      for (const { tile, image } of trees) {
        image.setTexture(texture.key, 'crown').setDisplaySize(56, 64).setFlipX((tile.x + tile.y) % 3 === 0);
      }
    });
  }
  fit();
  const weather = region === 'valley' ? forestShower(root, map, distance, surfaces, reduced) : undefined;
  return {fit, weather};
}

export function shadeLedge(graphics: Phaser.GameObjects.Graphics, face: readonly Point[], levels: number) {
  const [a, b] = face;
  const h = (b.y - a.y) / 2;
  graphics.lineStyle(2, 0xede1bb, .65).lineBetween(a.x, a.y + 1, b.x, b.y + 1);
  for (let row = 0; row < levels * 2 + 1; row++) {
    const dy = row * BASE_THICKNESS;
    const x = row % 2 ? 30 : 12;
    const y = a.y + dy + h * x / 20;
    graphics.lineStyle(1, 0x302b27, .5).lineBetween(a.x, a.y + dy, b.x, b.y + dy)
      .lineBetween(a.x + x, y, a.x + x, y + BASE_THICKNESS);
  }
}
