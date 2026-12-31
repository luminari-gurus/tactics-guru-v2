import { dimensionDoorMarks, drawDimensionDoorMark } from './dimensionDoorImpact';
import { activeSolidFogCells } from '../domain/solidFog';
import { drawSolidFogMarker } from './solidFogMarker';
import { activeIceStormCells } from '../domain/iceStorm';
import { coneOfColdImpactCells, drawIceStormImpact, drawIceStormMark, iceStormImpactCells } from './iceStormImpact';
import { activeSpikeGrowthCells } from '../domain/spikeGrowth';
import { regionalTerrainTints } from '../terrain/materials';
import Phaser from 'phaser';
import type { CellPosition, ContentCatalog, MapId } from '../content/types';
import type { BattleEvent, BattleState } from '../domain/types';
import { guardedEffect } from '../domain/effects';
import { buildBoardPresentation, landmarkOccludes, OCCUPANT_LAYER, terrainHidingTile, type DesertLandmark } from '../geometry/boardPresentation';
import { CANOPY_ART, canopyAlphas, canopyBounds, stackedLayerAlpha, unitArtSize, unitBounds, unitOverlayOffsets } from '../geometry/canopy';
import { boardBounds, fitBoard, orderTiles, projectTile, tileFaces, BASE_THICKNESS, ELEVATION_STEP, MAX_BOARD_SCALE, TILE_HEIGHT, TILE_WIDTH, type BoardRegion, type Bounds, type Point, type Tile } from '../geometry/iso';
import { constrainView, DRAG_THRESHOLD, faceContainsPoint, MAX_ZOOM, pickTileCandidates, screenToBoard, type View } from '../geometry/picking';
import { HEALTH_BAR, HEALTH_COLORS, healthArc, healthBarScale, healthColor, healthFraction } from './healthBar';
import { abilityPresentation, showsSnareBadge, type CombatFeedback, type SignatureKind } from './abilityPresentation';
import { displacedFeedbackTexts, feedbackLabelY, fitFeedbackColumns, groupCombatFeedback } from './combatFeedbackLayout';
import { combatPresentationTiming, type CombatPresentationTiming } from './combatPace';
import { criticalImpacts, drawCriticalImpact, type CriticalImpact } from './criticalImpact';
import { drawFireballImpact, fireballImpactAlpha, fireballImpactCells } from './fireballImpact';
import type { TargetOverlay, HoverPreview } from '../ui/targetPreview';
import { readCombatPacePreference } from '../ui/combatPacePreference';
import { displayName } from '../ui/hud';
import { drawDesertLandmark } from './desertLandmark';
import { tintedTerrainSurface } from './terrainSurface';
import { mountLandscape, shadeLedge, studyRegion } from './skyBelow';
import { drawSide, drawStudyMark, paint, rangerDraw, studyHealth } from './skySignals';

const REACHABLE_COLOR = 0x46d7c7;
const ACTIVE_COLOR = 0xffd36a;
const SELECTED_COLOR = 0xffffff;
const BOB_HEIGHT = 2;
const BOB_CYCLE_MS = 1200;
// A tile draws an opaque column top and a separate textured surface over it.
// Split the fade across both layers so their combined opacity stays at 30%.
const OCCLUDING_TERRAIN_LAYER_ALPHA = stackedLayerAlpha(2, 0.3);
const CANOPY_BOUNDS = { left: -CANOPY_ART.radius, top: CANOPY_ART.top, right: CANOPY_ART.radius, bottom: CANOPY_ART.bottom } as const;
const cellKey = (cell: CellPosition): string => `${cell.x},${cell.y}`;
const DEFAULT_COLUMN_COLORS = { left: 0x354538, right: 0x4c6050, top: 0x5b7157 } as const;
const DESERT_LANDMARK_BOUNDS = { left: -27, top: -31, right: 27, bottom: 15 } as const;

/** Optional presentation-only board look; battle rules never read it. */
export interface BoardStyle {
  readonly id: string;
  readonly columnColors?: { readonly left: number; readonly right: number; readonly top: number };
  readonly surfaceTint?: number;
}

type FeedbackStack = { labels: Phaser.GameObjects.Text[]; left: number; right: number; top: number; bottom: number };
type FeedbackLabel = {
  text: Phaser.GameObjects.Text; anchor: Point; kind: CombatFeedback['kind']; unitId: number;
  unitName: string; message: string; artHeight: number;
};

/** Draws snapshots and sends selection intent; combat state belongs to BattleScene. */
export class BoardRenderer {
  private readonly root: Phaser.GameObjects.Container;
  readonly study;
  readonly landscape?: ReturnType<typeof mountLandscape>;
  private readonly board;
  /** Drawn, pickable tiles: `void` cells exist for the rules but are open air. */
  private readonly solidTiles;
  private readonly byCell;
  private readonly bounds: Bounds;
  private readonly highlights = new Map<string, Phaser.GameObjects.Image>();
  private readonly images = new Map<number, Phaser.GameObjects.Image>();
  private readonly healthBars = new Map<number, Phaser.GameObjects.Graphics>();
  private readonly guardBadges = new Map<number, Phaser.GameObjects.Graphics>();
  private readonly snareBadges = new Map<number, Phaser.GameObjects.Graphics>();
  private moving: { unitId: number; point: Point; depth: number } | null = null;
  private readonly rings = new Map<number, Phaser.GameObjects.Graphics>();
  private readonly canopies: { tile: Tile; image: Phaser.GameObjects.Image }[] = [];
  private readonly landmarks: { tile: Tile & { depth: number; desertLandmark?: DesertLandmark }; image: Phaser.GameObjects.Image }[] = [];
  private readonly surfaces: { tile: Tile; image: Phaser.GameObjects.Image }[] = [];
  private readonly raisedTerrain: {
    tile: Tile & { depth: number };
    faces: readonly (readonly Point[])[];
    column: Phaser.GameObjects.Image;
    surface: Phaser.GameObjects.Container;
  }[] = [];
  /** Raised tiles to fade while a fully hidden tile is highlighted. */
  private readonly hidingTerrain = new Map<string, readonly Tile[]>();
  private view: View = { x: 0, y: 0, scale: 1 };
  // Layout constraints may temporarily clamp the camera; retain the last navigation intent.
  private navigationView: View = { x: 0, y: 0, scale: 1 };
  private viewport = { width: 1, height: 1 };
  private region: BoardRegion = { x: 0, y: 0, width: 1, height: 1 };
  private fitScale = 1;
  private snapshot: BattleState | undefined;
  private reachable: readonly CellPosition[] = [];
  private path: readonly CellPosition[] = [];
  private targets: readonly TargetOverlay[] = [];
  private hoverPreview: HoverPreview | null = null;
  private selected: Tile | null = null;
  private selectionEvents = 0;
  private picking: { point: Point; keys: string; index: number } | null = null;
  private animatedSnapshot: BattleState | undefined;
  private presentation: CombatPresentationTiming | null = null;
  private effect: { kind: SignatureKind; actorId: number; targetId: number; progress: number;
    from: Point; to: Point; feedback: {unitId: number; text: string; x: number; y: number; visible: boolean}[] } | null = null;
  private effectLabels: FeedbackLabel[] = [];
  private doorMarks: ReturnType<typeof dimensionDoorMarks> = [];
  private iceStormCells: readonly CellPosition[] = [];
  private coneOfColdCells: readonly CellPosition[] = [];
  private fireballCells: readonly CellPosition[] = [];
  private criticalGraphics: Phaser.GameObjects.Graphics | null = null;
  private criticalEffects: (CriticalImpact & {center: Point; progress: number; visible: boolean; reducedMotion: boolean})[] = [];

  private idle = false;
  private bobId: number | null = null;
  private bobElapsed = 0;
  private bobOffset = 0;
  private bobBase: Point | null = null;
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  /** Absolute offsets from the authoritative tile anchor never accumulate across refreshes. */
  private readonly updateIdle = (_time: number, delta: number): void => {
    this.landscape?.weather?.update(_time, this.view, this.idle && !this.animatedSnapshot,
      this.targets.length > 0 || !!this.hoverPreview || !!this.selected);
    if (this.bobId === null) return;
    this.bobElapsed = (this.bobElapsed + delta) % BOB_CYCLE_MS;
    this.bobOffset = -BOB_HEIGHT * (1 - Math.cos(2 * Math.PI * this.bobElapsed / BOB_CYCLE_MS)) / 2;
    this.placeBob();
    // Update only the changing sprite diagnostics, not all board geometry each frame.
    const game = document.querySelector<HTMLElement>('#game');
    if (!game?.dataset.battleReport) return;
    const report = JSON.parse(game.dataset.battleReport);
    const unit = report.units.find((u: { id: number }) => u.id === this.bobId);
    if (unit) {
      const image = this.images.get(this.bobId)!;
      unit.position = { x: image.x, y: image.y };
      unit.bobOffset = this.bobOffset;
      const base = this.root.getWorldTransformMatrix().transformPoint(this.bobBase!.x, this.bobBase!.y);
      const actual = image.getWorldTransformMatrix().transformPoint(0, 0);
      unit.baseAnchorError = Math.hypot(base.x - actual.x, base.y - actual.y);
      unit.anchorError = Math.hypot(base.x - actual.x, base.y + this.bobOffset * this.view.scale - actual.y);
    }
    game.dataset.battleReport = JSON.stringify(report);
  };
  private readonly motionChanged = (): void => {
    this.landscape?.weather?.reset();
    this.syncBob();
    this.publish();
  };

  setIdle(idle: boolean): void {
    this.idle = idle;
    this.syncBob();
  }

  private syncBob(): void {
    const snapshot = this.snapshot;
    const activeId = snapshot?.initiative[snapshot.activeIndex];
    const active = snapshot?.units.find(unit => unit.id === activeId);
    const next = !this.study && this.idle && !this.animatedSnapshot && !this.reducedMotion.matches
      && snapshot?.outcome === 'ongoing' && active && active.hp > 0 ? active.id : null;
    if (next !== this.bobId) {
      if (this.bobId !== null) {
        const unit = snapshot?.units.find(unit => unit.id === this.bobId);
        const image = this.images.get(this.bobId);
        if (image?.scene) {
          const point = unit ? projectTile(this.byCell.get(cellKey(unit.cell))!) : this.bobBase;
          if (point) image.setPosition(point.x, point.y);
        }
      }
      this.bobId = next;
      this.bobElapsed = 0;
      this.bobOffset = 0;
    }
    this.placeBob();
  }

  private placeBob(): void {
    if (this.bobId === null || !this.snapshot) return;
    const unit = this.snapshot.units.find(unit => unit.id === this.bobId)!;
    const point = projectTile(this.byCell.get(cellKey(unit.cell))!);
    this.bobBase = point;
    this.images.get(unit.id)!.setPosition(point.x, point.y + this.bobOffset);
  }

  constructor(private readonly scene: Phaser.Scene, private readonly catalog: ContentCatalog, private readonly mapId: MapId,
    private readonly onSelect: (cell: CellPosition | null) => void, style?: BoardStyle) {
    this.board = buildBoardPresentation(catalog, mapId);
    this.solidTiles = this.board.tiles.filter(tile => tile.terrain !== 'void');
    this.byCell = new Map(this.board.tiles.map(tile => [cellKey(tile), tile]));
    this.root = scene.add.container();
    this.study = studyRegion(mapId);
    const colors = this.study === 'valley' ? {left:0x908470,right:0x5e5548,top:0x777049}
      : this.study === 'desert' ? {left:0xab7145,right:0x845035,top:0xd8ab76}
      : style?.columnColors ?? DEFAULT_COLUMN_COLORS;
    const columnPrefix = this.study ?? (style?.columnColors ? `column-${style.id}` : 'column');
    for (const tile of orderTiles(this.board.tiles)) {
      const point = projectTile(tile);
      if (tile.terrain === 'void') {
        // Keep a highlight so cursor/overlay bookkeeping stays total over the map.
        const highlight = scene.add.image(point.x - 44, point.y - 24, this.highlightTexture(0))
          .setOrigin(0).setDisplaySize(88,48).setDepth(tile.depth + 2).setVisible(false);
        this.highlights.set(cellKey(tile), highlight);
        this.root.add(highlight);
        continue;
      }
      // Repeated immutable column shapes share a texture; depth and placement stay per tile.
      const columnBounds = {left:-TILE_WIDTH/2, top:-TILE_HEIGHT/2, right:TILE_WIDTH/2, bottom:TILE_HEIGHT/2 + BASE_THICKNESS + tile.elevation * ELEVATION_STEP};
      const columnKey = this.shapeTexture(`${columnPrefix}-${tile.elevation}`, columnBounds, graphics => {
        const local = tileFaces({x:0,y:0,elevation:tile.elevation});
        graphics.translateCanvas(0, tile.elevation * ELEVATION_STEP);
        for (const [points,color] of [[local.left,colors.left],[local.right,colors.right],[local.top,colors.top]] as const)
          graphics.fillStyle(color).fillPoints(points.map(p=>new Phaser.Math.Vector2(p.x,p.y)),true);
        if (this.study) {
          shadeLedge(graphics, local.left, tile.elevation);
          shadeLedge(graphics, local.right, tile.elevation);
        }
      });
      const column = scene.add.image(point.x + columnBounds.left, point.y + columnBounds.top, columnKey)
        .setOrigin(0).setDisplaySize(TILE_WIDTH, columnBounds.bottom - columnBounds.top).setDepth(tile.depth);
      const surface = scene.add.container(point.x, point.y).setScale(1, TILE_HEIGHT / TILE_WIDTH).setDepth(tile.depth + 1);
      const tint = regionalTerrainTints[tile.terrain];
      const surfaceKey = tint === undefined || style?.surfaceTint !== undefined ? tile.surfaceAssetId
        : tintedTerrainSurface(scene.textures, tile.surfaceAssetId, tint);
      const image = scene.add.image(0, 0, surfaceKey).setOrigin(0.5)
        .setDisplaySize(TILE_WIDTH / Math.SQRT2, TILE_WIDTH / Math.SQRT2).setRotation(Math.PI / 4);
      if (style?.surfaceTint !== undefined) image.setTint(style.surfaceTint);
      surface.add(image);
      this.surfaces.push({ tile, image });
      const highlight = scene.add.image(point.x - 44, point.y - 24, this.highlightTexture(0))
        .setOrigin(0).setDisplaySize(88,48).setDepth(tile.depth + 2);
      this.highlights.set(cellKey(tile), highlight);
      this.root.add([column, surface, highlight]);
      if (tile.elevation > 0) this.raisedTerrain.push({ tile, faces: Object.values(tileFaces(tile)), column, surface });
      if (tile.desertLandmark) {
        const { left, top, right, bottom } = DESERT_LANDMARK_BOUNDS;
        const variant = tile.desertLandmark;
        const key = this.shapeTexture(`landmark-${variant}`, DESERT_LANDMARK_BOUNDS,
          graphics => drawDesertLandmark(graphics, variant));
        // Obstacles are occupants, not ground material: paint above the
        // tile's grid outline and overlays, while preserving painter order.
        const landmark = scene.add.image(point.x + left, point.y + top, key)
          .setOrigin(0).setDisplaySize(right - left, bottom - top).setDepth(tile.depth + OCCUPANT_LAYER);
        this.root.add(landmark);
        this.landmarks.push({ tile, image: landmark });
      }
      if (tile.terrain === 'forest') {
        const trunk = scene.add.graphics().setDepth(tile.depth + OCCUPANT_LAYER);
        if (this.study) trunk.fillStyle(0x221e17, .45).fillEllipse(point.x + 6,point.y,31,11)
          .fillStyle(0x4e3928).fillRect(point.x - 2, point.y - 28, 5, 28);
        else trunk.fillStyle(0x63452d).fillRect(point.x - 4, point.y - 40, 8, 40);
        // Vector foliage shares the pure occlusion bounds and needs no new art assets.
        // Flatten it into one image: fading a Graphics object fades each ellipse
        // separately, and the overlaps hide a unit that the fade should reveal.
        const { left, top, right, bottom } = CANOPY_BOUNDS;
        const key = this.shapeTexture('foliage', CANOPY_BOUNDS, graphics => {
          graphics.fillStyle(0x183f30).fillEllipse(0, -50, CANOPY_ART.radius * 2, 64);
          graphics.fillStyle(0x2b6641).fillEllipse(-8, -55, 34, 42);
          graphics.fillStyle(0x3b7e4b).fillEllipse(8, -61, 30, 35);
        });
        const foliage = scene.add.image(point.x + left, point.y + top, key)
          .setOrigin(0).setDisplaySize(right - left, bottom - top).setDepth(tile.depth + OCCUPANT_LAYER);
        this.root.add([trunk, foliage]);
        this.canopies.push({ tile, image: foliage });
      }
    }
    if (this.study) this.landscape = mountLandscape(this.root, catalog.maps[mapId], this.study, this.surfaces, this.canopies, this.reducedMotion);
    const raised = this.raisedTerrain.map(({ tile }) => tile);
    for (const tile of this.board.tiles) {
      const hiding = terrainHidingTile(tile, raised);
      if (hiding.length) this.hidingTerrain.set(cellKey(tile), hiding);
    }
    for (const occupant of this.board.occupants) {
      const asset = catalog.assets[occupant.assetId];
      const art = unitArtSize(asset);
      const image = scene.add.image(0, 0, occupant.assetId)
        .setOrigin(occupant.anchor.x / asset.runtimeWidth, occupant.anchor.y / asset.runtimeHeight)
        .setDisplaySize(art.width, art.height);
      const ring = scene.add.graphics();
      this.images.set(occupant.id, image);
      this.rings.set(occupant.id, ring);
      const health = scene.add.graphics();
      this.healthBars.set(occupant.id, health);
      const badge = scene.add.graphics().setVisible(false);
      const shield = [[-7,-8],[7,-8],[6,2],[0,8],[-6,2]].map(([x,y])=>new Phaser.Math.Vector2(x,y));
      badge.fillStyle(this.study ? paint.ink : 0x172033).fillPoints(shield,true);
      badge.lineStyle(2,this.study ? paint.silver : 0xa9f3e6).strokePoints(shield,true);
      badge.lineStyle(2,0xffffff).lineBetween(0,-4,0,4).lineBetween(-3,0,3,0);
      this.guardBadges.set(occupant.id, badge);
      const snare = scene.add.graphics().setVisible(false);
      snare.fillStyle(this.study ? paint.ink : 0x172033).fillEllipse(0,0,14,16);
      snare.lineStyle(1,this.study ? paint.silver : 0xa9f3e6).strokeEllipse(0,0,14,16);
      snare.lineStyle(1.5,0xffffff);
      for(let arm=0;arm<6;arm++) {
        const angle=arm*Math.PI/3-Math.PI/2,dx=Math.cos(angle),dy=Math.sin(angle);
        snare.lineBetween(0,0,dx*5.5,dy*5.5);
        for(const side of [-1,1])snare.lineBetween(dx*3.5,dy*3.5,
          dx*2-side*dy*1.5,dy*2+side*dx*1.5);
      }
      this.snareBadges.set(occupant.id, snare);
      this.root.add([ring, image, health, badge, snare]);
    }
    // Reserve sprite space on every cell so moving never escapes the fitted bounds.
    // Reserve the maximum bounded bar extent on every cell (also during movement).
    const rectangles = [boardBounds(this.solidTiles), ...this.solidTiles.map(tile => {
      const p = projectTile(tile);
      return {left:p.x-48, right:p.x+24, top:p.y-46, bottom:p.y+19};
    }), ...this.canopies.map(({ tile }) => canopyBounds(tile)),
      ...this.solidTiles.flatMap(tile => this.board.occupants.map(occupant => {
        const asset = catalog.assets[occupant.assetId];
        return unitBounds(tile, { x: occupant.anchor.x / asset.runtimeWidth, y: occupant.anchor.y / asset.runtimeHeight },
          unitArtSize(asset));
      }))];
    this.reducedMotion.addEventListener('change', this.motionChanged);
    scene.events.on(Phaser.Scenes.Events.UPDATE, this.updateIdle);
    scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.idle = false;
      this.presentation = null;
      this.bobId = null;
      this.bobOffset = 0;
      scene.events.off(Phaser.Scenes.Events.UPDATE, this.updateIdle);
      this.reducedMotion.removeEventListener('change', this.motionChanged);
    });
    this.bounds = {
      left: Math.min(...rectangles.map(r => r.left)), right: Math.max(...rectangles.map(r => r.right)),
      top: Math.min(...rectangles.map(r => r.top)) - BOB_HEIGHT, bottom: Math.max(...rectangles.map(r => r.bottom)),
    };
  }

  /** Local shape cache, bounded by elevations and the overlay flag combinations.
   * Six pixels per board unit preserves the maximum fitted 1.5 × 4 zoom density.
   * Textures are owned by this game's manager and reused across scene restarts.
   */
  private shapeTexture(name:string, bounds:Bounds, draw:(graphics:Phaser.GameObjects.Graphics)=>void):string {
    const key=`battle-shape-v1-${name}`;
    if(!this.scene.textures.exists(key)) {
      const graphics=this.scene.make.graphics({x:0,y:0},false);
      const density=MAX_BOARD_SCALE*MAX_ZOOM;
      graphics.scaleCanvas(density,density).translateCanvas(-bounds.left,-bounds.top);
      draw(graphics);
      graphics.generateTexture(key,Math.ceil((bounds.right-bounds.left)*density),Math.ceil((bounds.bottom-bounds.top)*density));
      graphics.destroy();
    }
    return key;
  }

  private highlightTexture(flags:number):string {
    return this.shapeTexture(`${this.study ? 'silver' : 'highlight'}-${flags}`,{left:-44,top:-24,right:44,bottom:24},graphics=>{
      if (this.study) drawStudyMark(graphics, flags);
      else {
        const vertices=tileFaces({x:0,y:0,elevation:0}).top.map(p=>new Phaser.Math.Vector2(p.x,p.y));
        graphics.lineStyle(0.8,0x17291f,0.6).strokePoints(vertices,true);
        if(flags&1024) {
          graphics.lineStyle(3,0xff9c42).strokePoints(vertices.map(p=>new Phaser.Math.Vector2(p.x*0.65,p.y*0.65)),true);
          graphics.fillStyle(0xff9c42).fillTriangle(-4,12,4,12,0,5);
        }
        if(flags&1) {
          graphics.fillStyle(REACHABLE_COLOR,0.26).fillPoints(vertices,true);
          graphics.lineStyle(1.5,REACHABLE_COLOR,0.85).strokePoints(vertices,true);
        }
        if(flags&2) graphics.lineStyle(3,ACTIVE_COLOR).strokePoints(vertices,true);
        if(flags&4) graphics.lineStyle(2.5,0xb9b1ff).strokePoints(vertices,true);
        if(flags&8) graphics.lineStyle(2.5,SELECTED_COLOR).strokePoints(vertices.map(p=>new Phaser.Math.Vector2(p.x*0.78,p.y*0.78)),true);
        if(flags&128) {
          graphics.fillStyle(0xb48aff,0.25).fillPoints(vertices,true);
          graphics.lineStyle(1.5,0xd3b7ff).strokePoints(vertices.map(p=>new Phaser.Math.Vector2(p.x*0.9,p.y*0.9)),true);
          graphics.fillStyle(0xffffff).fillCircle(-3,13,1.3).fillCircle(3,13,1.3);
        }
        if(flags&256) graphics.lineStyle(2.5,0xffffff).strokeEllipse(0,0,18,9);
        if(flags&512) {
          graphics.fillStyle(0xff82c4,0.4).fillPoints(vertices,true);
          graphics.lineStyle(2.5,0xffb9df).strokePoints(vertices,true);
          graphics.lineStyle(4,0x172033).lineBetween(-5,13,5,13).lineBetween(0,9,0,17);
          graphics.lineStyle(2,0xffffff).lineBetween(-5,13,5,13).lineBetween(0,9,0,17);
        }
        if(flags&48) {
          const valid=!!(flags&16),color=valid?0x63eba0:0xff867c;
          graphics.fillStyle(color,0.32).fillPoints(vertices,true);
          graphics.lineStyle(flags&64?3.5:2,color).strokePoints(vertices,true);
          // A check / X at the front edge stays clear of the unit's feet and reads without color.
          graphics.lineStyle(4,0x172033).lineBetween(-5,10,valid?-1:5,16).lineBetween(valid?-1:-5,16,6,8);
          graphics.lineStyle(2,0xffffff).lineBetween(-5,10,valid?-1:5,16).lineBetween(valid?-1:-5,16,6,8);
          if(flags&64) graphics.lineStyle(2,0xffffff).strokePoints(vertices.map(p=>new Phaser.Math.Vector2(p.x*0.82,p.y*0.82)),true);
        }
      }
      if(flags&8192) drawSolidFogMarker(graphics);
      if(flags&4096) drawIceStormMark(graphics,7);
      if(flags&2048) {
        // A thorn shape distinct from movement, target checks, and the danger triangle.
        for(const x of [-8,0,8]){
          graphics.lineStyle(4,this.study ? paint.ink : 0x351443).lineBetween(x-3,0,x,-7).lineBetween(x,-7,x+3,0);
          graphics.lineStyle(2,this.study ? paint.clay : 0xffb9df).lineBetween(x-3,0,x,-7).lineBetween(x,-7,x+3,0);
        }
      }
    });
  }

  present(snapshot: BattleState, reachable: readonly CellPosition[], selected: CellPosition | null, path: readonly CellPosition[] = [], targets: readonly TargetOverlay[] = [], hover: HoverPreview | null = null, danger: readonly CellPosition[] = []): void {
    // Modal/layout refreshes must not remove a defeated target before impact.
    snapshot = this.animatedSnapshot ?? snapshot;
    this.snapshot = snapshot;
    this.reachable = reachable;
    this.path = path;
    this.targets = this.animatedSnapshot ? [] : targets;
    this.hoverPreview = this.animatedSnapshot ? null : hover;
    this.selected = selected ? this.byCell.get(cellKey(selected)) ?? null : null;
    const activeId = snapshot.initiative[snapshot.activeIndex];
    const active = snapshot.units.find(unit => unit.id === activeId)!;
    const dangerKeys = new Set((this.animatedSnapshot ? [] : danger).map(cellKey));
    const fogKeys = new Set(activeSolidFogCells(snapshot,this.catalog).map(cellKey));
    const iceKeys = new Set(activeIceStormCells(snapshot,this.catalog).map(cellKey));
    const spikeKeys = new Set(activeSpikeGrowthCells(snapshot,this.catalog).map(cellKey));
    const reachableKeys = new Set(reachable.map(cellKey));
    const pathKeys = new Set(path.map(cellKey));
    const targetByCell = new Map(this.targets.map(target => [cellKey(target.cell),target]));
    const hoverKeys = new Set(this.hoverPreview?.cells.map(cellKey));
    const hoverTargetKeys = new Set(this.hoverPreview?.targets.map(cellKey));
    for (const tile of this.board.tiles) {
      const key = cellKey(tile);
      const target = targetByCell.get(key);
      const flags = (reachableKeys.has(key) && key !== cellKey(active.cell) ? 1 : 0)
        | (key === cellKey(active.cell) ? 2 : 0) | (pathKeys.has(key) ? 4 : 0) | (this.selected === tile && !target ? 8 : 0)
        | (target ? target.valid ? 16 : 32 : 0) | (target?.selected ? 64 : 0)
        | (hoverKeys.has(key) ? 128 : 0) | (this.hoverPreview && key===cellKey(this.hoverPreview.origin) ? 256 : 0)
        | (hoverTargetKeys.has(key) && !target ? 512 : 0) | (dangerKeys.has(key) ? 1024 : 0) | (spikeKeys.has(key) ? 2048 : 0) | (iceKeys.has(key) ? 4096 : 0) | (fogKeys.has(key) ? 8192 : 0);
      this.highlights.get(key)!.setTexture(this.highlightTexture(flags));
    }
    for (const unit of snapshot.units) {
      const tile = this.byCell.get(cellKey(unit.cell))!;
      const point = projectTile(tile);
      const depth = tile.depth;
      const moving = this.moving?.unitId === unit.id ? this.moving : null;
      const position = moving?.point ?? point;
      const unitDepth = moving?.depth ?? depth;
      this.images.get(unit.id)!.setPosition(position.x, position.y).setDepth(unitDepth + OCCUPANT_LAYER).setVisible(unit.hp > 0);
      const definition = unit.side === 'player' ? this.catalog.heroes[unit.defId] : this.catalog.enemies[unit.defId];
      this.drawHealth(unit.id, healthFraction(unit.hp, definition.stats.maxHp), unit.hp > 0);
      this.placeHealth(unit.id, position, unitDepth);
      this.guardBadges.get(unit.id)!.setVisible(guardedEffect(unit) !== null);
      this.snareBadges.get(unit.id)!.setVisible(showsSnareBadge(unit, snapshot.units));
      this.placeBadges(unit.id, position, unitDepth);
      const ring = this.rings.get(unit.id)!.clear().setDepth(depth + 2.25).setVisible(unit.hp > 0);
      if (this.study) ring.setPosition(0, 0).fillStyle(0x241915, .32).fillEllipse(point.x + 5, point.y, 34, 12)
        .fillStyle(0x241915, .42).fillEllipse(point.x, point.y, 20, 8);
      if (this.study) drawSide(ring,point.x,point.y,unit.side==='player');
      else ring.lineStyle(unit.id === activeId ? 3 : 2, unit.id === activeId ? ACTIVE_COLOR : unit.side === 'player' ? 0x6ddbf5 : 0xf17a73)
        .strokeEllipse(point.x, point.y, 26, 12);
    }
    this.updateCanopies(snapshot);
    this.updateTerrainOcclusion(snapshot);
    this.syncBob();
    this.root.sort('depth');
    this.publish();
  }

  /** `movingTile` places the unit in motion between the cells of its path. */
  private updateCanopies(snapshot: BattleState, movingTile?: Tile): void {
    if (!this.canopies.length) return;
    const units = snapshot.units.filter(unit => unit.hp > 0).map(unit => {
      const tile = movingTile && this.moving?.unitId === unit.id ? movingTile : this.byCell.get(cellKey(unit.cell))!;
      const image = this.images.get(unit.id)!;
      const art = unitBounds(tile, { x: image.originX, y: image.originY },
        { width: image.displayWidth, height: image.displayHeight });
      return { tile, art: { ...art, top: art.top - BOB_HEIGHT } };
    });
    const alphas = canopyAlphas(this.canopies.map(({ tile }) => tile), units, this.catalog.maps[this.mapId].height);
    this.canopies.forEach(({ image }, i) => image.setAlpha(alphas[i]));
  }

  private updateTerrainOcclusion(snapshot: BattleState): void {
    if (!this.raisedTerrain.length && !this.landmarks.length) return;
    const living = snapshot.units.filter(unit => unit.hp > 0).map(unit => {
      const tile = this.byCell.get(cellKey(unit.cell))!;
      const moving = this.moving?.unitId === unit.id ? this.moving : null;
      const anchor = moving?.point ?? projectTile(tile);
      const image = this.images.get(unit.id)!;
      const left = anchor.x - image.originX * image.displayWidth;
      const top = anchor.y - image.originY * image.displayHeight;
      return {
        depth: moving?.depth ?? tile.depth,
        art: { left, top: top - BOB_HEIGHT, right: left + image.displayWidth, bottom: top + image.displayHeight },
        center: {
          x: anchor.x + (0.5 - image.originX) * image.displayWidth,
          y: anchor.y + (0.5 - image.originY) * image.displayHeight,
        },
      };
    });
    // Landmarks only fade for living unit art behind them, never for grid lines.
    for (const { tile, image } of this.landmarks) {
      image.setAlpha(living.some(unit => landmarkOccludes(tile, unit)) ? CANOPY_ART.fadedAlpha : 1);
    }
    // Keep the painter order and tile hit testing intact. An elevated foreground
    // face can cover a unit's body even though its cell and target are still live.
    // A hidden tile the player can act on also needs its highlight shown.
    const highlighted = this.hidingTerrain.size
      ? [...this.reachable, ...this.targets.map(target => target.cell), ...(this.selected ? [this.selected] : [])] : [];
    const revealing = new Set(highlighted.flatMap(cell => this.hidingTerrain.get(cellKey(cell)) ?? []));
    for (const { tile, faces, column, surface } of this.raisedTerrain) {
      const occludes = revealing.has(tile) || living.some(({ depth, center }) => tile.depth > depth
        && center.x >= column.x && center.x <= column.x + column.displayWidth
        && center.y >= column.y && center.y <= column.y + column.displayHeight
        && faces.some(face => faceContainsPoint(face, center)));
      const alpha = occludes ? OCCLUDING_TERRAIN_LAYER_ALPHA : 1;
      column.setAlpha(alpha);
      surface.setAlpha(alpha);
    }
  }

  /** Tween view objects only; snapshots and command results remain unchanged. */
  animate(before: BattleState, after: BattleState, events: readonly BattleEvent[]): { done: Promise<void>; cancel: () => void } {
    const move = events.find((e): e is Extract<BattleEvent,{type:'moved' | 'pushed'}> => e.type==='moved' || e.type==='pushed');
    const {signature, feedback: outcomes} = abilityPresentation(events, this.catalog);
    const feedback = groupCombatFeedback(outcomes);
    const criticals = criticalImpacts(events);
    const fireball = fireballImpactCells(events), iceStorm = iceStormImpactCells(events);
    const coneOfCold=coneOfColdImpactCells(events), cold=iceStorm.length?iceStorm:coneOfCold;
    const blast = cold.length ? cold : fireball, door=dimensionDoorMarks(events);
    const tileFeedback=blast.length>0 || door.length>0;
    const criticalTargets = new Set(criticals.map(impact => impact.targetId));
    // Preferences take effect on the next action, never midway through this tween.
    const timing = combatPresentationTiming(move
      ? { kind: 'move', steps: move.path.length - 1, hasFeedback: feedback.length > 0 }
      : { kind: signature || tileFeedback ? 'signature' : feedback.length ? 'feedback' : 'turn', signatureKind: signature?.kind, hasFeedback: feedback.length > 0 || tileFeedback },
    readCombatPacePreference(), this.reducedMotion.matches);
    this.presentation = timing;
    // Teleport snaps to the accepted location; only the two stationary marks fade.
    this.animatedSnapshot = door.length ? after : before;
    this.present(this.animatedSnapshot, [], null);
    const marker={progress:0};
    const labels:Phaser.GameObjects.Text[]=[];
    const anchor=(id:number)=>projectTile(this.byCell.get(cellKey(before.units.find(u=>u.id===id)!.cell))!);
    for(const item of feedback) {
      const p=anchor(item.unitId);
      const artHeight=this.images.get(item.unitId)!.displayHeight;
      const offsets=unitOverlayOffsets(artHeight);
      const y=p.y+(item.kind==='guard'?16:item.kind==='defeat'?offsets.defeat:offsets.damage);
      const text=this.scene.add.text(p.x,y,item.text,{fontFamily:'sans-serif',fontSize:'18px',fontStyle:'bold',
        color:this.study?'#'+paint.oyster.toString(16):item.kind==='guard'?'#a9f3e6':'#ffffff',
        backgroundColor:this.study?'#'+paint.ink.toString(16):'#172033',padding:{x:4,y:2},align:'center'})
        .setResolution(2).setOrigin(0.5).setDepth(10001).setVisible(!signature || timing.reducedMotion);
      this.root.add(text);labels.push(text);
      const unitName=displayName(before.units.find(unit=>unit.id===item.unitId)!.defId);
      this.effectLabels.push({text,anchor:p,kind:item.kind,unitId:item.unitId,unitName,message:item.text,artHeight});
    }
    const graphics=signature && !timing.reducedMotion ? this.scene.add.graphics().setDepth(10000) : null;
    const pose = this.study && graphics && signature?.kind === 'high_shot' && this.scene.textures.exists('sky-draw')
      ? rangerDraw(this.images.get(signature.actorId)!, anchor(signature.targetId).x > anchor(signature.actorId).x)
      : undefined;
    pose?.(0);
    if(graphics && signature){
      this.root.add(graphics);
      const a=anchor(signature.actorId),b=anchor(signature.targetId);
      const fromChest=unitOverlayOffsets(this.images.get(signature.actorId)!.displayHeight).chest;
      const toChest=unitOverlayOffsets(this.images.get(signature.targetId)!.displayHeight).chest;
      this.effect={kind:signature.kind,actorId:signature.actorId,targetId:signature.targetId,progress:0,
        from:{x:a.x,y:a.y+fromChest},to:{x:b.x,y:b.y+toChest},
        feedback:feedback.map((item,i)=>({unitId:item.unitId,text:item.text,x:labels[i].x,y:labels[i].y,visible:false}))};
    }
    // The accepted cast owns these tile-local overlays. Use the overlay layer
    // below occupants and leave all save, damage and defeat labels untouched.
    this.doorMarks=door;
    this.fireballCells=fireball;
    this.iceStormCells=iceStorm;
    this.coneOfColdCells=coneOfCold;
    const tileMarks=[...blast.map(cell=>({cell,role:null})),...door];
    const tileGraphics=tileMarks.flatMap(({cell,role})=>{
      const tile=this.byCell.get(cellKey(cell));
      if(!tile || tile.terrain==='void')return [];
      const point=projectTile(tile);
      const flare=this.scene.add.graphics().setPosition(point.x,point.y).setDepth(tile.depth+2.1);
      if(role)drawDimensionDoorMark(flare,role);
      else if(cold.length)drawIceStormImpact(flare);else drawFireballImpact(flare);
      this.root.add(flare);
      return [flare];
    });
    // Each accepted critical owns one burst for this presentation. Draw frames on
    // the existing tween; redraws, camera changes and resume never create impacts.
    this.criticalEffects = criticals.map(impact => {
      const point = anchor(impact.targetId);
      const chest=unitOverlayOffsets(this.images.get(impact.targetId)!.displayHeight).chest;
      return {...impact, center:{x:point.x,y:point.y+chest}, progress:0,
        visible:!signature || timing.reducedMotion, reducedMotion:timing.reducedMotion};
    });
    if(this.criticalEffects.length){
      // Keep health/status annotations and result labels above the compact burst.
      this.criticalGraphics = this.scene.add.graphics().setDepth(8999);
      this.root.add(this.criticalGraphics);
      this.drawCriticalEffects();
    }
    // New objects need sorting immediately, not only after a later HUD refresh.
    this.root.sort('depth');
    this.layoutFeedback();
    this.publish();
    let complete!:()=>void;const done=new Promise<void>(resolve=>{complete=resolve;});let finished=false;
    let tween:Phaser.Tweens.Tween | undefined;
    const finish=()=>{
      if(finished)return;finished=true;tween?.stop();
      pose?.(1);
      labels.forEach(l=>{if(l.scene)l.destroy();});if(graphics?.scene)graphics.destroy();
      if(this.criticalGraphics?.scene)this.criticalGraphics.destroy();
      this.criticalGraphics=null;this.criticalEffects=[];
      for(const flare of tileGraphics)if(flare.scene)flare.destroy();
      this.doorMarks=[];
      this.fireballCells=[];
      this.iceStormCells=[];
      this.coneOfColdCells=[];
      this.effectLabels=[];this.animatedSnapshot=undefined;this.presentation=null;this.effect=null;this.moving=null;
      // Scene shutdown destroys the display list before canceling this presentation.
      // Resolve cancellation without touching images whose scene/texture binding is gone.
      if(this.root.scene)this.present(after,[],null);
      complete();
    };
    const completeDelay=timing.resultHoldMs ?? 0;
    tween=this.scene.tweens.add({targets:marker,progress:1,duration:timing.durationMs-completeDelay,completeDelay,onUpdate:()=>{
      if(finished)return;
      if(!this.root.scene){finish();return;}
      // Reduced motion holds stationary feedback, then snaps to the accepted state.
      if(timing.reducedMotion)return;
      if(tileGraphics.length){
        const alpha=fireballImpactAlpha(marker.progress,timing.reducedMotion);
        for(const flare of tileGraphics)flare.setAlpha(alpha);
      }
      if(this.criticalEffects.length){
        const start=signature?0.45:0;
        for(const impact of this.criticalEffects){
          impact.visible=marker.progress>=start;
          impact.progress=Math.max(0,Math.min(1,(marker.progress-start)/(1-start)));
        }
        this.drawCriticalEffects();
      }
      if(graphics && signature && this.effect){
        const {from:a,to:b}=this.effect,p=marker.progress;
        const release = pose ? .18 : 0;
        pose?.(this.reducedMotion.matches ? 1 : p);
        const travel=Math.min(1,(p-release)/(.45-release)),impact=Math.max(0,(p-0.45)/0.55);
        const angle=Math.atan2(b.y-a.y,b.x-a.x),dx=Math.cos(angle),dy=Math.sin(angle);
        const size=Math.max(1,0.65/this.view.scale);
        graphics.clear();
        if(signature.kind==='guarded_strike'){
          // A blade sweeps toward the defender; its white edge reads without color.
          if(p<0.6){
            const x=a.x+(b.x-a.x)*travel,y=a.y+(b.y-a.y)*travel;
            graphics.lineStyle(7*size,0xffd36a,1-impact).beginPath()
              .arc(x,y,23*size,angle-1.3+travel,angle+0.8+travel).strokePath();
            graphics.lineStyle(2*size,0xffffff,1-impact).lineBetween(a.x,a.y,x,y);
          }
          if(signature.guarded){
            const x=a.x-22*size,y=a.y+4;
            const shield=[[-12,-13],[12,-13],[10,3],[0,14],[-10,3]].map(([dx,dy])=>new Phaser.Math.Vector2(x+dx*size,y+dy*size));
            graphics.fillStyle(this.study ? paint.ink : 0x163d3b,0.9).fillPoints(shield,true);
            graphics.lineStyle(3*size,this.study ? paint.silver : 0x86ead6).strokePoints(shield,true);
            graphics.lineStyle(2*size,0xffffff).lineBetween(x,y-8*size,x,y+7*size);
          }
        }else if(p>=release && p<0.45){
          const x=a.x+(b.x-a.x)*travel,y=a.y+(b.y-a.y)*travel;
          if(signature.kind==='scorching_ray'){
            // A continuous white-hot beam, not a travelling arrow or orb.
            // Reduced motion uses the stationary, named result instead.
            graphics.lineStyle(9*size,0xff5b24,0.8).lineBetween(a.x,a.y,x,y);
            graphics.lineStyle(3*size,0xfff4cc).lineBetween(a.x,a.y,x,y);
          }else if(signature.kind==='high_shot'){
            if (this.study) graphics.lineStyle(5*size,paint.ink).lineBetween(x-dx*28*size,y-dy*28*size,x,y);
            graphics.lineStyle(3*size,this.study ? paint.oyster : 0xffe3a0).lineBetween(x-dx*28*size,y-dy*28*size,x,y);
            graphics.fillStyle(0xffffff).fillTriangle(x+dx*5*size,y+dy*5*size,x-(dx*7+dy*5)*size,y-(dy*7-dx*5)*size,x-(dx*7-dy*5)*size,y-(dy*7+dx*5)*size);
            graphics.lineStyle(2*size,0xffe3a0).lineBetween(x-(dx*25+dy*5)*size,y-(dy*25-dx*5)*size,x-dx*18*size,y-dy*18*size);
          }else{
            graphics.lineStyle(7*size,this.study ? paint.silver : 0x9c85ff,0.35).lineBetween(x-dx*32*size,y-dy*32*size,x,y);
            graphics.fillStyle(this.study ? paint.ink : 0x9c85ff,0.3).fillCircle(x,y,12*size);
            graphics.fillStyle(this.study ? paint.oyster : 0xb9adff).fillCircle(x,y,7*size);
            graphics.fillStyle(0xffffff).fillCircle(x+2*size,y-2*size,3*size);
          }
        }
        if(p>=0.45 && !signature.missed && !criticalTargets.has(signature.targetId)){
          const radius=(8+impact*19)*size;
          graphics.lineStyle(3*size,this.study ? paint.oyster : signature.kind==='magic_missile'?0xc4b9ff:0xffe3a0,1-impact).strokeCircle(b.x,b.y,radius);
          for(let i=0;i<4;i++){
            const theta=i*Math.PI/2+Math.PI/4;
            graphics.lineStyle(2*size,0xffffff,1-impact).lineBetween(b.x+Math.cos(theta)*radius,b.y+Math.sin(theta)*radius,
              b.x+Math.cos(theta)*(radius+8*size),b.y+Math.sin(theta)*(radius+8*size));
          }
        }
        labels.forEach((label,i)=>{
          const visible=feedback[i].kind==='guard' || p>=0.45;
          label.setVisible(visible);this.effect!.feedback[i].visible=visible;
        });
        this.effect.progress=p;
      }
      if(graphics || this.criticalGraphics){
        // Update only the transient fields; geometry diagnostics need no per-frame recomputation.
        const game=document.querySelector<HTMLElement>('#game')!;
        const report=JSON.parse(game.dataset.battleReport!);report.effect=this.effect;report.feedbackBounds=this.feedbackBounds();
        report.criticalImpacts=this.criticalImpactReport();
        game.dataset.battleReport=JSON.stringify(report);
      }
      if(!move)return;
      const progress=marker.progress*(move.path.length-1),i=Math.min(Math.floor(progress),move.path.length-2);
      if(i<0)return;
      const a=this.byCell.get(cellKey(move.path[i]))!,b=this.byCell.get(cellKey(move.path[i+1]))!;
      const p=projectTile(a),q=projectTile(b),t=progress-i;
      const point = {x:p.x+(q.x-p.x)*t,y:p.y+(q.y-p.y)*t}, depth = (t<0.5?a:b).depth;
      this.moving = {unitId:move.unitId,point,depth};
      this.images.get(move.unitId)!.setPosition(point.x,point.y).setDepth(depth+OCCUPANT_LAYER);
      if (this.study) {
        const start = projectTile(this.byCell.get(cellKey(move.path[0]))!);
        this.rings.get(move.unitId)!.setPosition(point.x - start.x, point.y - start.y).setDepth(depth + 2.25);
      }
      this.placeHealth(move.unitId,point,depth);
      this.placeBadges(move.unitId,point,depth);
      const movingTile={x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,elevation:a.elevation+(b.elevation-a.elevation)*t};
      this.updateCanopies(before,movingTile);
      this.updateTerrainOcclusion(before);
      this.root.sort('depth');
      const game=document.querySelector<HTMLElement>('#game')!;
      const report=JSON.parse(game.dataset.battleReport!);
      const unit=report.units.find((u:{id:number})=>u.id===move.unitId);
      const bar=this.healthBars.get(move.unitId)!;
      unit.position=point;unit.depth=depth+OCCUPANT_LAYER;
      unit.health.position={x:bar.x,y:bar.y};unit.health.depth=bar.depth;
      const screen=this.root.getWorldTransformMatrix().transformPoint(bar.x,bar.y);
      unit.health.screen={x:screen.x,y:screen.y};
      unit.guard=this.badgeReport(this.guardBadges.get(move.unitId)!);
      unit.snare=this.badgeReport(this.snareBadges.get(move.unitId)!);
      report.landmarks = this.landmarkReport();
      report.fadedTerrain = this.fadedTerrainReport();
      game.dataset.battleReport=JSON.stringify(report);
    },onComplete:finish});
    return {done,cancel:finish};
  }

  fit(width: number, height: number, region: BoardRegion): void {
    // Responsive panel layout can precede Phaser's fullscreen resize event.
    // Do not mix its new DOM geometry with stale viewport dimensions: the
    // following scale resize fits the settled viewport with the original zoom.
    if (width !== window.innerWidth || height !== window.innerHeight) return;
    const layout = fitBoard(this.bounds, region);
    const viewportChanged = width !== this.viewport.width || height !== this.viewport.height;
    if(viewportChanged)this.resetPicking();
    // Saved intent can exceed a temporary layout's cap; center using the bounded zoom.
    const zoom = Math.max(1, Math.min(MAX_ZOOM, this.navigationView.scale / this.fitScale));
    this.viewport = { width, height };
    this.landscape?.fit();
    this.region = region;
    this.fitScale = layout.scale;
    // A temporary HUD expansion must not become a permanent zoom or pan.
    // Reapply navigation intent on layout changes; a real viewport change refits it.
    const center={x:region.x+region.width/2,y:region.y+region.height/2};
    this.applyView(viewportChanged ? {scale:layout.scale*zoom,x:center.x+(layout.x-center.x)*zoom,y:center.y+(layout.y-center.y)*zoom} : this.navigationView, viewportChanged);
  }

  /** A fresh battle is centered after its initial automatic turns settle the HUD. */
  resetView(): void {
    this.applyView(fitBoard(this.bounds, this.region));
  }

  private applyView(view: View, navigation = true): void {
    const constrained=constrainView(view, this.bounds, this.region, this.fitScale);
    if(constrained.x!==this.view.x || constrained.y!==this.view.y || constrained.scale!==this.view.scale)this.resetPicking();
    this.view = constrained;
    if (navigation) this.navigationView = constrained;
    this.root.setPosition(this.view.x, this.view.y).setScale(this.view.scale);
    this.layoutFeedback();
    this.drawCriticalEffects();
    for (const bar of this.healthBars.values()) bar.setScale(healthBarScale(this.view.scale));
    if(this.snapshot) for(const unit of this.snapshot.units) {
      const tile=this.byCell.get(cellKey(unit.cell))!;
      const moving=this.moving?.unitId===unit.id?this.moving:null;
      this.placeBadges(unit.id,moving?.point??projectTile(tile),moving?.depth??tile.depth);
    }
    this.publish();
  }

  private placeBadges(id:number, point:Point, depth:number):void {
    // Both status symbols stay at least 12 CSS pixels wide at fitted mobile scale.
    const scale=Math.max(1,12/(14*this.view.scale));
    const x=point.x-this.images.get(id)!.displayWidth/2-9*scale;
    // Stay attached in board space; the canvas clip hides offscreen annotations.
    for(const badge of [this.guardBadges.get(id)!,this.snareBadges.get(id)!])badge.setPosition(
      x,
      point.y-Math.max(28,8*scale+8/this.view.scale-HEALTH_BAR.offsetY))
      .setScale(scale).setDepth(9001+depth/10000);
  }

  private badgeReport(badge:Phaser.GameObjects.Graphics) {
    const screen=this.root.getWorldTransformMatrix().transformPoint(badge.x,badge.y);
    return {visible:badge.visible,position:{x:badge.x,y:badge.y},screen:{x:screen.x,y:screen.y},
      width:14*badge.scaleX*this.view.scale,height:16*badge.scaleY*this.view.scale,
      depth:badge.depth,interactive:!!badge.input};
  }

  // Informational annotations must clear foreground tiles; combat effects start at 10000.
  private placeHealth(id:number, point:Point, depth:number):void {
    this.healthBars.get(id)!.setPosition(point.x,point.y+HEALTH_BAR.offsetY).setDepth(9000+depth/10000);
  }

  private drawHealth(id:number, ratio:number, visible:boolean):void {
    const bar=this.healthBars.get(id)!;
    bar.clear().setVisible(visible).setScale(healthBarScale(this.view.scale));
    const stroke=(fraction:number,width:number,color:number)=>{
      const points=healthArc(fraction);
      bar.lineStyle(width,color,1).beginPath().moveTo(points[0].x,points[0].y);
      for(const p of points.slice(1))bar.lineTo(p.x,p.y);
      bar.strokePath();
    };
    stroke(1,HEALTH_BAR.track,this.study ? paint.ink : HEALTH_COLORS.background);
    if(ratio>0)stroke(ratio,HEALTH_BAR.fill,this.study ? studyHealth(ratio) : healthColor(ratio));
    if(this.study && ratio <= .25) bar.lineStyle(2,paint.clay).lineBetween(0,0,0,6);
  }

  private measureFeedback(messages: readonly string[]): FeedbackStack[] {
    // Keep labels legible when the whole board is fitted into short mobile viewports.
    // Coordinates remain board-local, including the extra separation for defeat.
    const scale=Math.max(1,14/(18*this.view.scale));
    const resultHeights = new Map<number, number>();
    for (const [index, {text,kind,unitId}] of this.effectLabels.entries()) {
      if(text.text!==messages[index])text.setText(messages[index]);
      text.setScale(scale);
      if (kind==='result') resultHeights.set(unitId,text.height*scale);
    }
    const labelsByUnit = new Map<number, Phaser.GameObjects.Text[]>();
    for (const {text,anchor,kind,unitId,artHeight} of this.effectLabels) {
      const height=text.height*scale;
      text.setPosition(anchor.x,feedbackLabelY(anchor.y,unitOverlayOffsets(artHeight).result,kind,height,this.view.scale,resultHeights.get(unitId)));
      const labels=labelsByUnit.get(unitId);
      if(labels)labels.push(text);
      else labelsByUnit.set(unitId,[text]);
    }
    // Keep each unit's result/defeat stack readable inside the clipped region.
    // Move the stack together so clamping cannot collapse two labels into one.
    const stacks:FeedbackStack[]=[];
    for(const labels of labelsByUnit.values()){
      const left=Math.min(...labels.map(t=>t.x-t.displayWidth/2)),right=Math.max(...labels.map(t=>t.x+t.displayWidth/2));
      const top=Math.min(...labels.map(t=>t.y-t.displayHeight/2)),bottom=Math.max(...labels.map(t=>t.y+t.displayHeight/2));
      const {x,y,scale}=this.view,r=this.region;
      const dx=Math.max((r.x+4-x)/scale-left,Math.min(0,(r.x+r.width-4-x)/scale-right));
      const dy=Math.max((r.y+4-y)/scale-top,Math.min(0,(r.y+r.height-4-y)/scale-bottom));
      labels.forEach(t=>t.setPosition(t.x+dx,t.y+dy));
      stacks.push({labels,left:left+dx,right:right+dx,top:top+dy,bottom:bottom+dy});
    }
    return stacks;
  }

  private layoutFeedback():void {
    const messages=this.effectLabels.map(label=>label.message);
    let stacks=this.measureFeedback(messages);
    // Clamping can put different units at the same edge. Only on collision,
    // collect their intact stacks into columns. Reserve hidden impact labels
    // too, so the group does not jump when damage/defeat becomes visible.
    if(stacks.some((a,i)=>stacks.some((b,j)=>i<j && a.left<b.right && b.left<a.right && a.top<b.bottom && b.top<a.bottom))){
      const {x,y,scale}=this.view,r=this.region,gap=3/scale;
      const clipWidth=(r.width-8)/scale,clipHeight=(r.height-8)/scale;
      // When detached from the unit anchors, measure the full unit names;
      // compact to a short unit name and the existing #id if necessary.
      // If neither fits, restore the original label geometry; the log still names the unit.
      let columns=null;
      for(const compact of [false,true]){
        stacks=this.measureFeedback(displacedFeedbackTexts(this.effectLabels,compact)).sort((a,b)=>a.top-b.top);
        columns=fitFeedbackColumns(stacks,clipWidth,clipHeight,gap);
        if(columns)break;
      }
      if(!columns){
        stacks=this.measureFeedback(messages).sort((a,b)=>a.top-b.top);
        columns=fitFeedbackColumns(stacks,clipWidth,clipHeight,gap) ?? [{
          stacks,width:Math.max(...stacks.map(s=>s.right-s.left)),
          height:stacks.reduce((sum,s)=>sum+s.bottom-s.top,0)+gap*(stacks.length-1),
        }];
      }
      const width=columns.reduce((sum,c)=>sum+c.width,0)+gap*(columns.length-1);
      const center=(Math.min(...stacks.map(s=>s.left))+Math.max(...stacks.map(s=>s.right)))/2;
      let left=Math.max((r.x+4-x)/scale,Math.min(center-width/2,(r.x+r.width-4-x)/scale-width));
      for(const column of columns){
        const columnX=left+column.width/2;
        let top=Math.max((r.y+4-y)/scale,Math.min(column.stacks[0].top,(r.y+r.height-4-y)/scale-column.height));
        for(const stack of column.stacks){
          const dx=columnX-(stack.left+stack.right)/2,dy=top-stack.top;
          stack.labels.forEach(t=>t.setPosition(t.x+dx,t.y+dy));
          top+=stack.bottom-stack.top+gap;
        }
        left+=column.width+gap;
      }
    }
    if(this.effect)this.effectLabels.forEach(({text},i)=>{
      const label=this.effect!.feedback[i];label.x=text.x;label.y=text.y;label.text=text.text;
    });
  }

  private feedbackBounds(){return this.effectLabels.filter(({text})=>text.visible).map(({text})=>{
    const r=text.getBounds();return {text:text.text,x:r.x,y:r.y,width:r.width,height:r.height};
  });}

  private drawCriticalEffects():void {
    const graphics=this.criticalGraphics;
    if(!graphics?.scene)return;
    graphics.clear();
    const size=Math.max(1,0.65/this.view.scale);
    for(const impact of this.criticalEffects)if(impact.visible)
      drawCriticalImpact(graphics,impact.center,impact.progress,size,impact.reducedMotion);
  }

  private criticalImpactReport(){
    const matrix=this.root.getWorldTransformMatrix();
    return this.criticalEffects.map(impact=>{
      const point=matrix.transformPoint(impact.center.x,impact.center.y);
      return {...impact,screen:{x:point.x,y:point.y},scale:Math.max(1,0.65/this.view.scale),
        depth:this.criticalGraphics?.depth,interactive:!!this.criticalGraphics?.input};
    });
  }

  pan(dx: number, dy: number): boolean {
    this.resetPicking();
    const before = this.view;
    this.applyView({ ...before, x: before.x + dx, y: before.y + dy });
    return this.view.x !== before.x || this.view.y !== before.y;
  }

  zoom(factor: number, anchor: Point): boolean {
    this.resetPicking();
    const before = this.view;
    const point = screenToBoard(anchor, this.view);
    const scale = Math.max(this.fitScale, Math.min(this.fitScale * MAX_ZOOM, this.view.scale * factor));
    this.applyView({ x: anchor.x - point.x * scale, y: anchor.y - point.y * scale, scale });
    return this.view.scale !== before.scale || this.view.x !== before.x || this.view.y !== before.y;
  }

  select(point: Point): void {
    const candidates=this.pickCandidates(point),keys=candidates.map(cellKey).join('|');
    const same=this.picking?.keys===keys && Math.hypot(point.x-this.picking.point.x,point.y-this.picking.point.y)<DRAG_THRESHOLD;
    const index=same ? (this.picking!.index+1)%candidates.length : 0;
    this.picking=candidates.length ? {point,keys,index} : null;
    this.selectionEvents++;
    const tile=candidates[index];
    this.onSelect(tile ? {x:tile.x,y:tile.y} : null);
  }

  cellAt(point: Point): CellPosition | null {
    const candidates=this.pickCandidates(point),keys=candidates.map(cellKey).join('|');
    const same=this.picking?.keys===keys && Math.hypot(point.x-this.picking.point.x,point.y-this.picking.point.y)<DRAG_THRESHOLD;
    const tile=candidates[same ? this.picking!.index : 0];
    return tile ? { x: tile.x, y: tile.y } : null;
  }

  screenPoint(cell: CellPosition): Point | null {
    const tile = this.byCell.get(cellKey(cell));
    if (!tile) return null;
    const local = projectTile(tile);
    return { x: this.view.x + local.x * this.view.scale, y: this.view.y + local.y * this.view.scale };
  }

  resetPicking(): void { this.picking=null; }

  get pickingHint(): string {
    const count=this.picking?.keys.split('|').length ?? 0;
    return count>1 ? `Overlap ${this.picking!.index+1}/${count}: tap/click again for next tile · ` : '';
  }

  private hitsImage(point: Point, bounds: Bounds, image: Phaser.GameObjects.Image): boolean {
    if (point.x < bounds.left || point.x >= bounds.right || point.y < bounds.top || point.y >= bounds.bottom) return false;
    const x = Math.floor((point.x - bounds.left) * image.frame.realWidth / (bounds.right - bounds.left));
    const y = Math.floor((point.y - bounds.top) * image.frame.realHeight / (bounds.bottom - bounds.top));
    return Boolean(this.scene.textures.getPixelAlpha(x, y, image.texture.key, image.frame.name));
  }

  private pickCandidates(point: Point): Tile[] {
    const local=screenToBoard(point,this.view);
    const candidates=pickTileCandidates(this.solidTiles,local);
    let artTile: Tile | undefined;
    let depth = candidates.length ? candidates[0].depth + 1 : -Infinity;
    for (const { tile, image } of this.landmarks) {
      if (image.depth < depth) continue;
      const bounds = { left: image.x, top: image.y, right: image.x + image.displayWidth, bottom: image.y + image.displayHeight };
      if (!this.hitsImage(local, bounds, image)) continue;
      artTile = tile;
      depth = image.depth;
    }
    // Use the authoritative unit cell and anchor, independent of animation offsets.
    const units=(this.snapshot?.units ?? []).filter(unit=>unit.hp>0).map(unit=>({unit,tile:this.byCell.get(cellKey(unit.cell))!}))
      .sort((a,b)=>b.tile.depth-a.tile.depth);
    for(const {unit,tile} of units){
      if(tile.depth+OCCUPANT_LAYER<depth)continue;
      const image=this.images.get(unit.id)!;
      const bounds=unitBounds(tile,{x:image.originX,y:image.originY},
        {width:image.displayWidth,height:image.displayHeight});
      if(!this.hitsImage(local,bounds,image))continue;
      artTile=tile;
      break;
    }
    return artTile ? [artTile,...candidates.filter(candidate=>cellKey(candidate)!==cellKey(artTile))] : candidates;
  }

  private landmarkReport() {
    return this.landmarks.map(({ tile, image }) => ({
      tile, depth: image.depth, gridDepth: this.highlights.get(cellKey(tile))!.depth, alpha: image.alpha,
    }));
  }

  private fadedTerrainReport() {
    return this.raisedTerrain.filter(({ column }) => column.alpha < 1)
      .map(({ tile, column, surface }) => ({ x: tile.x, y: tile.y, columnAlpha: column.alpha, surfaceAlpha: surface.alpha }));
  }

  private publish(): void {
    if (!this.snapshot) return;
    const matrix = this.root.getWorldTransformMatrix();
    const surfaceErrors = this.surfaces.flatMap(({ tile, image }) => {
      const half = image.width / 2;
      const corners = [{ x: -half, y: -half }, { x: half, y: -half }, { x: half, y: half }, { x: -half, y: half }];
      return tileFaces(tile).top.map((point, i) => {
        const expected = matrix.transformPoint(point.x, point.y);
        const actual = image.getWorldTransformMatrix().transformPoint(corners[i].x, corners[i].y);
        return Math.hypot(actual.x - expected.x, actual.y - expected.y);
      });
    });
    const units = this.snapshot.units.map(unit => {
      const image = this.images.get(unit.id)!;
      const tile = this.byCell.get(cellKey(unit.cell))!;
      const projected = projectTile(tile);
      const bobOffset = unit.id === this.bobId ? this.bobOffset : 0;
      const expected = matrix.transformPoint(projected.x, projected.y + bobOffset);
      const base = matrix.transformPoint(projected.x, projected.y);
      const actual = image.getWorldTransformMatrix().transformPoint(0, 0);
      return { id: unit.id, unitId: unit.defId, side: unit.side, tile: { ...unit.cell, elevation: tile.elevation },
        guard:this.badgeReport(this.guardBadges.get(unit.id)!),
        snare:this.badgeReport(this.snareBadges.get(unit.id)!),
        health: (()=>{
          const bar=this.healthBars.get(unit.id)!;
          const definition=unit.side==='player'?this.catalog.heroes[unit.defId]:this.catalog.enemies[unit.defId];
          const ratio=healthFraction(unit.hp,definition.stats.maxHp);
          const screen=matrix.transformPoint(bar.x,bar.y);
          return {hp:unit.hp,maxHp:definition.stats.maxHp,ratio,color:this.study ? studyHealth(ratio) : healthColor(ratio),visible:bar.visible,
            position:{x:bar.x,y:bar.y},screen:{x:screen.x,y:screen.y},depth:bar.depth,scale:bar.scaleX,
            interactive:!!bar.input};
        })(),
        assetId: image.texture.key, origin: { x: image.originX, y: image.originY },
        display: { width: image.displayWidth, height: image.displayHeight }, depth: image.depth,
        position: { x: image.x, y: image.y }, bobOffset, baseAnchorError: Math.hypot(base.x - actual.x, base.y - actual.y), anchorError: Math.hypot(expected.x - actual.x, expected.y - actual.y) };
    });
    const { x, y, scale } = this.view;
    document.querySelector<HTMLElement>('#game')!.dataset.battleReport = JSON.stringify({
      viewport: this.viewport, region: this.region, transform: this.view, tiles: this.board.tiles, units,
      activeId: this.snapshot.initiative[this.snapshot.activeIndex], commandCount: this.snapshot.commandCount,
      reachable: this.reachable, path: this.path, targets: this.targets, hover: this.hoverPreview, selected: this.selected ? { x: this.selected.x, y: this.selected.y, elevation: this.selected.elevation } : null,
      selectionEvents: this.selectionEvents, objectCount: this.scene.children.length + this.root.length + this.surfaces.length,
      shapeTextures: this.scene.textures.getTextureKeys().filter(key=>key.startsWith('battle-shape-v1-')).sort().map(key=>{
        const source=this.scene.textures.get(key).getSourceImage();
        return {key,width:source.width,height:source.height,rgbaBytes:source.width*source.height*4};
      }),
      effect: this.effect,
      criticalImpacts: this.criticalImpactReport(),
      ...(this.doorMarks.length ? { dimensionDoorImpact: this.doorMarks } : {}),
      ...(this.coneOfColdCells.length ? { coneOfColdImpact: this.coneOfColdCells } : {}),
      ...(this.iceStormCells.length ? { iceStormImpact: this.iceStormCells } : {}),
      ...(this.fireballCells.length ? { fireballImpact: this.fireballCells } : {}),
      presentation: this.presentation,
      feedbackBounds: this.feedbackBounds(),
      depthOrder: this.root.list.map(object => Number('depth' in object ? object.depth : 0)),
      surfaceCornerError: Math.max(...surfaceErrors),
      canopies: this.canopies.map(({ tile, image }) => ({ tile, depth: image.depth, alpha: image.alpha })),
      landmarks: this.landmarkReport(),
      fadedTerrain: this.fadedTerrainReport(),
      bounds: { left: x + this.bounds.left * scale, right: x + this.bounds.right * scale,
        top: y + this.bounds.top * scale, bottom: y + this.bounds.bottom * scale },
    });
  }
}
