import type Phaser from 'phaser';
import { BASE_THICKNESS, TILE_HEIGHT, TILE_WIDTH, projectTile, type Tile, type Point } from '../geometry/iso';
import type { MapRecord } from '../content/types';
import type { BattlefieldSource, GeneratedBattlefieldSource } from '../content/battlefieldTypes';
import { landscapeWeather } from './skyWeather';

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
  materials: new URL('./sky/materials.webp', import.meta.url).href,
  roots: new URL('./sky/roots.webp', import.meta.url).href,
  sandstone: new URL('./sky/sandstone.webp', import.meta.url).href,
  chalk: new URL('./sky/chalk.webp', import.meta.url).href,
  reeds: new URL('./sky/reeds.webp', import.meta.url).href,
  basalt: new URL('./sky/basalt.webp', import.meta.url).href,
  bench: new URL('./sky/bench.webp', import.meta.url).href,
  masonry: new URL('./sky/masonry.webp', import.meta.url).href,
  ice: new URL('./sky/ice.webp', import.meta.url).href,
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
  if (mapId === 'map:woodland_crossing' || mapId === 'map:hobgoblin_formation') return 'forest';
  if (mapId === 'map:ruined_approach') return 'shattered-citadel';
  // Older authored patrols and guardians predate generated biome descriptors.
  const arena = /^map:(.+)_(?:patrol|guardian_arena)_\d+$/.exec(mapId)?.[1];
  if (!arena) return;
  if (arena === 'tundra_family') return 'winter-tundra';
  return (Object.keys(pigments) as Landscape[]).find(id => id.replaceAll('-', '_') === arena);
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

// Each strip has two baked projections. Place them at the foot of the
// last row and column. The edge never enters the picking or camera bounds.
const facing = {
  valley:'arch', forest:'roots', grassland:'chalk', desert:'sandstone', wetlands:'reeds',
  'underdeep-caverns':'basalt', quarry:'bench', graveyard:'masonry', 'ember-wastes':'basalt',
  'winter-tundra':'ice', 'storm-coast':'basalt', 'shattered-citadel':'masonry',
} as const satisfies Record<Landscape, keyof typeof art>;

function support(root: Phaser.GameObjects.Container, map: MapRecord, texture: Phaser.Textures.Texture) {
  const width = 2*TILE_WIDTH, rise = 2*TILE_HEIGHT;
  const {width: sheetWidth, height} = texture.getSourceImage();
  const near = projectTile({x:map.width - 1, y:map.height - 1, elevation:0});
  for (const side of [-1, 1]) {
    const frame = String(side);
    if (!texture.has(frame)) texture.add(frame,0,side < 0 ? 0 : sheetWidth/2,0,sheetWidth/2,height);
    const count = (side < 0 ? map.width : map.height) / 4;
    for (let bay = 0; bay < count; bay++) {
      const x = near.x + (side === 1 ? bay : -bay - 1)*width;
      const y = near.y + TILE_HEIGHT/2 + BASE_THICKNESS - (bay + 1)*rise - 2;
      root.add(root.scene.add.image(x, y, texture.key, frame).setOrigin(0)
        .setDisplaySize(width + .6, height/2).setDepth(-1));
    }
  }
  root.sort('depth');
}

const meadow: Record<string, number> = { grass:0, stone:1, water:2, grass_path:3 };
const mineral: Record<string, number> = {
  grass:0, grass_path:0, sand:1, water:2, ice:3, snow:4, rubble:5, rock:5, lava_flow:6, stone:7,
};

function paintGround(texture: Phaser.Textures.Texture, surfaces: Picture[], woodland: boolean) {
  const columns = woodland ? 2 : 4, size = woodland ? 128 : 96;
  for (const {tile, image} of surfaces) {
    const material = (woodland ? meadow : mineral)[tile.terrain ?? ''];
    if (material === undefined) continue;
    // Three by three contiguous samples keep seams aligned between cells.
    const x = (material % columns)*3 + tile.x%3, y = Math.floor(material/columns)*3 + tile.y%3;
    const frame = x + '-' + y;
    if (!texture.has(frame)) texture.add(frame,0,x*size+1,y*size+1,size-2,size-2);
    image.setTexture(texture.key,frame).setDisplaySize(TILE_WIDTH / Math.SQRT2, TILE_WIDTH / Math.SQRT2);
  }
}

export function mountLandscape(root: Phaser.GameObjects.Container, map: MapRecord, region: Landscape | undefined,
  surfaces: Picture[], trees: Picture[], reduced: MediaQueryList) {
  const scene = root.scene;
  // Spread optional uploads over frames. Several decodes often finish on
  // the same tick as the first enemy step. A restart drops this board’s queue.
  const uploads: (() => void)[] = [];
  // Never put discretionary art on the critical content-loader path. A lost
  // request leaves the ordinary playable surface and all picking intact.
  function load(name: keyof typeof art, ready: (texture: Phaser.Textures.Texture) => void) {
    const key = 'sky-' + name;
    if (scene.textures.exists(key)) return ready(scene.textures.get(key));
    const source = new Image();
    source.src = art[name];
    void source.decode().then(() => {
      if (!root.scene) return;
      uploads.push(() => {
        const texture = scene.textures.addImage(key, source);
        if (texture) ready(texture);
      });
    }, () => { /* Keep the playable surface on a failed decode. */ });
  }
  if (!region) return;
  if (!reduced.matches && map.spawns.some(unit => unit.unitId === 'ranger')) {
    load('draw', texture => {
      if (!texture.has('raise')) ['raise','draw','release'].forEach((name,i) => texture.add(name,0,i*80,0,80,80));
    });
  }
  const palette = pigments[region];
  const base = scene.add.graphics().setDepth(-3);
  const distance = scene.add.image(0, 0, '__WHITE').setVisible(false).setDepth(-2);
  const fit = () => {
    const {width, height} = scene.scale;
    base.clear().fillStyle(palette.air).fillRect(0, 0, width, height);
    distance.setPosition(width / 2, height / 2).setScale(1.11 * Math.max(width / distance.width, height / distance.height));
  };
  load(region === 'forest' ? 'valley' : region, texture => {
    distance.setTexture(texture.key).setVisible(true);
    fit();
  });
  load(facing[region], texture => support(root, map, texture));
  const woodland = region === 'valley' || region === 'forest' || region === 'grassland';
  load(woodland ? 'ground' : 'materials', texture => paintGround(texture, surfaces, woodland));
  if (trees.length) {
    load('pine', texture => {
      if (!texture.has('crown')) texture.add('crown', 0, 0, 0, 220, 230);
      for (const { tile, image } of trees) {
        image.setTexture(texture.key, 'crown').setDisplaySize(56, 64).setFlipX((tile.x + tile.y) % 3 === 0);
      }
    });
  }
  fit();
  const weather = landscapeWeather(region, root, map, distance, surfaces, reduced);
  return {fit, weather, uploadNext: () => uploads.shift()?.()};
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
