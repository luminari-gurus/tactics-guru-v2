import { classGearCatalog } from '../content/items';
import { rosterName } from './rosterName';
import { DUNGEON_ENCOUNTER_POLICY, LEGACY_ENCOUNTER_POLICY, VAULT_DUNGEON_SLOT, type EncounterSelection } from '../domain/dungeonEncounters';
import type { DungeonFloor, DungeonState, ExplorationCommand } from '../domain/dungeon';
import { workshopLocation, shopLocation, armedTrapAt, currentFloor, clearedDungeonSlots, discoveredSites, dungeonContactAt, dungeonStairStatus } from '../domain/dungeon';
import { SITE_LABELS, TRAP_HARM, type ExplorationSite } from '../domain/explorationSites';
import type { ItemId } from '../content/itemTypes';
import { MATERIAL_CATALOG, type MaterialId } from '../content/craftingMaterials';
import { currentSight, neighbors, poiCell } from '../domain/exploration';
import type { GeneratedMap } from '../map/generate';
import { createMapArt, ART_STYLES, type ArtStyle } from '../map/art';
import { BIOMES, type Terrain } from '../map/biomes';
import { floorPatch, floorPatchSeed } from './dungeonFloorTreatment';

export function dungeonBiomeLabel(s: DungeonState): string {
  return BIOMES.find(b => b.version === currentFloor(s).descriptor.biome)!.label;
}
type EncounterKind = EncounterSelection['kind'];
const encounterKinds: Record<EncounterKind, string> = { normal: 'Normal', elite: 'Elite', vault: 'Vault', boss: 'Guardian' };

export function dungeonContactLabel(floor: DungeonFloor, slot: number): string {
  const { kind, encounter } = floor.descriptor.encounters[slot].selection;
  const lead = encounter.roster.find(spawn => spawn.side === 'enemies');
  const label = slot === VAULT_DUNGEON_SLOT ? 'Optional vault' : encounterKinds[kind];
  return lead ? `${label} · ${rosterName(lead.unitId)}` : label;
}

export function dungeonEncounterLabel(s: DungeonState, slot: number): string {
  const selection = currentFloor(s).descriptor.encounters[slot].selection;
  const { kind } = selection;
  if (slot === VAULT_DUNGEON_SLOT) return 'Optional vault';
  if (kind !== 'boss') return `${encounterKinds[kind]} encounter ${slot + 1}`;
  const leader = selection.encounter.roster.find(spawn => spawn.side === 'enemies');
  if (selection.policy === LEGACY_ENCOUNTER_POLICY || selection.policy === DUNGEON_ENCOUNTER_POLICY || !leader || leader.unitId.startsWith('goblin_')) return 'Guardian · Goblins';
  return `Guardian · ${rosterName(leader.unitId)}`;
}

/** A gathering node the party has seen. It never shares its cell with a site, stair or encounter. */
interface SeenNode { readonly cell: number; readonly status: 'node' | 'gathered'; readonly materials: LootContent['materials'] }
type MapSite = ExplorationSite | SeenNode | { readonly status: 'shop' | 'workshop'; readonly cell: number };
const GROUND_LABELS: Record<MapSite['status'], string> = { ...SITE_LABELS, shop: 'Material shop', workshop: 'Workshop', node: 'Gathering node', gathered: 'Emptied gathering node' };

export function dungeonCellMarker(stair: '' | '↑' | '↓', encounter: EncounterKind | 'cleared' | undefined, hasLoot: boolean, site?: MapSite['status']): string {
  if (encounter && encounter !== 'cleared') return encounterKinds[encounter][0];
  if (stair) return stair;
  if (site === 'armed') return '▲';
  if (hasLoot) return '◆';
  if (site === 'open') return '■';
  if (site === 'workshop') return 'W';
  if (site === 'shop') return 'S';
  if (site === 'node') return '✿';
  return encounter === 'cleared' || site ? '✓' : '';
}

/** What the player must confirm before a step. */
export interface StepWarning { readonly title: string; readonly message: string }

const WASD_PREFERENCE_KEY = 'tactics-guru:dungeon-wasd';
const lanternBands = ['source', 'near', 'rim'] as const;

type LootContent = { readonly cell: number; readonly itemId?: ItemId; readonly remaining?: 0 | 1;
  readonly materials?: readonly { readonly materialId: MaterialId; readonly remaining: number }[] };
const hasContents = (loot: LootContent) => !!loot.remaining || !!loot.materials?.some(pile => pile.remaining > 0);

/** Presentation groups contents without changing encounter reward identities or pickup order. */
export function dungeonLootPiles(floor: DungeonFloor & { readonly loot?: readonly LootContent[] }): Map<number, readonly LootContent[]> {
  const piles = new Map<number, LootContent[]>();
  for (const loot of floor.loot ?? []) {
    if (!hasContents(loot)) continue;
    const contents = piles.get(loot.cell) ?? [];
    contents.push(loot);
    piles.set(loot.cell, contents);
  }
  return piles;
}

export function dungeonLootContents(contents: readonly LootContent[]): string {
  const quantities = new Map<ItemId, number>(), materials = new Map<MaterialId, number>();
  for (const loot of contents) {
    if (loot.itemId && loot.remaining) quantities.set(loot.itemId, (quantities.get(loot.itemId) ?? 0) + loot.remaining);
    for (const pile of loot.materials ?? []) if (pile.remaining) materials.set(pile.materialId, (materials.get(pile.materialId) ?? 0) + pile.remaining);
  }
  return [...[...quantities].sort(([a], [b]) => a.localeCompare(b)).map(([itemId, quantity]) => `${classGearCatalog[itemId].label} ×${quantity}`),
    ...[...materials].sort(([a], [b]) => a.localeCompare(b)).map(([id, quantity]) => `${MATERIAL_CATALOG[id].label} ×${quantity}`)].join(', ');
}

/** View-local art state and bindings; no simulation timer or authoritative DOM state. */
export class DungeonMap {
  readonly root = document.createElement('section');
  readonly controlsRoot = document.createElement('div');
  private art: ArtStyle = 'simple';
  private live = true;
  private state: DungeonState | null = null;
  private map: GeneratedMap | null = null;
  private readonly heading = document.createElement('h2');
  private readonly select = document.createElement('select');
  private readonly wasd: HTMLInputElement;
  private readonly grid = document.createElement('div');
  private readonly viewport = document.createElement('div');
  private readonly directions = document.createElement('div');
  private readonly markerDescription = document.createElement('p');
  private readonly adjacentEncounters = document.createElement('ul');
  private readonly lootGuide = document.createElement('p');
  private readonly lootHere = document.createElement('p');
  private readonly lootStatus = document.createElement('p');
  private readonly feedback = document.createElement('p');
  private feedbackTimer?: number;
  private readonly controls: { button: HTMLButtonElement; name: string; dx: number; dy: number }[] = [];
  private readonly cells: HTMLSpanElement[] = [];
  private readonly terrainCells = new Set<HTMLElement>();
  private readonly fallbackCells = new Set<HTMLElement>();
  private visual: { map: GeneratedMap; biome: string; patchSeed: number; revealed: Set<number>; sight: Set<number>; markers: number[] } | null = null;
  private readonly abort = new AbortController();
  private readonly resize = new ResizeObserver(() => this.scheduleLayout(false, true));
  private layoutFrame = 0;
  private layoutDirty = true;
  private revealPlayerX = false;
  private revealPlayerY = false;
  private layoutSize = { width: 0, height: 0 };
  private layoutParent: HTMLElement | null = null;
  private layoutScreen: HTMLElement | null = null;
  private layoutHeader: HTMLElement | null = null;
  private viewportScroll = { left: 0, top: 0 };
  private layoutGeometry: {
    width: number; height: number; left: number; top: number;
    cellWidth: number; cellHeight: number; columnStride: number; rowStride: number;
    maxLeft: number; maxTop: number;
  } | null = null;
  private readonly treatment = createMapArt(() => { if (this.live) this.paintArt(); });
  constructor(
    private readonly move: (command: ExplorationCommand, invoker: HTMLElement, warning: StepWarning | undefined) => void,
    private readonly locked: () => boolean,
    persistKeyboardPreference = true,
  ) {
    const el = <K extends keyof HTMLElementTagNameMap>(tag:K,text='') => { const n=document.createElement(tag);n.textContent=text;return n; };
    const signal = this.abort.signal;
    this.root.setAttribute('aria-label','Floor exploration');
    const label = el('label','Map art ');
    this.select.id='dungeon-art';this.select.setAttribute('aria-label','Map art');
    for (const style of ART_STYLES) { const option=el('option',style.label);option.value=style.id;this.select.append(option); }
    this.select.value=this.art;
    this.select.addEventListener('change',()=>{this.art=this.select.value as ArtStyle;this.paintArt();},{signal});
    label.append(this.select);
    const keyboardPreference = el('label');
    const wasd = el('input');
    wasd.type = 'checkbox';
    wasd.checked = true;
    try { if (persistKeyboardPreference) wasd.checked = localStorage.getItem(WASD_PREFERENCE_KEY) !== 'off'; }
    catch { /* Storage can be unavailable in a sandbox. */ }
    wasd.addEventListener('change', () => {
      try { if (persistKeyboardPreference) localStorage.setItem(WASD_PREFERENCE_KEY, wasd.checked ? 'on' : 'off'); }
      catch { /* The checkbox still applies for this visit. */ }
      this.updateKeyboardLabel();
    }, {signal});
    this.wasd = wasd;
    keyboardPreference.append(wasd, ' Enable WASD movement');
    this.grid.id='dungeon-map';this.grid.tabIndex=0;this.grid.setAttribute('role','application');
    this.viewport.className = 'dungeon-map-viewport';
    this.viewport.append(this.grid);
    this.grid.addEventListener('focus', () => this.scheduleLayout(true), {signal});
    this.markerDescription.id = 'dungeon-map-markers';
    this.markerDescription.hidden = true;
    this.grid.setAttribute('aria-describedby', this.markerDescription.id);
    this.adjacentEncounters.className = 'dungeon-adjacent-encounters';
    this.adjacentEncounters.setAttribute('role', 'list');
    this.adjacentEncounters.setAttribute('aria-label', 'Adjacent encounters');
    this.adjacentEncounters.hidden = true;
    this.lootGuide.className = 'dungeon-loot-guide';
    this.lootGuide.hidden = true;
    this.lootHere.className = 'dungeon-loot-here';
    this.lootHere.hidden = true;
    this.lootStatus.className = 'dungeon-loot-status';
    this.lootStatus.setAttribute('role', 'status');
    this.lootStatus.setAttribute('aria-atomic', 'true');
    this.grid.addEventListener('click',e=>{
      if(!this.live||!this.state||!this.map||this.locked()||document.hidden||!(e.target instanceof Element))return;
      const cell=e.target.closest<HTMLElement>('[data-cell]');
      if(!cell) {
        if (this.grid.classList.contains('sparse-floor')) this.announce('Choose an adjacent cell or use the direction controls.');
        return;
      }
      const destination=Number(cell.dataset.cell),floor=currentFloor(this.state);
      if(neighbors(floor.position,this.map.width,this.map.height).includes(destination))this.requestStep(this.state, this.map.width, destination, this.grid);
      else this.announce('Choose an adjacent cell or use the direction controls.');
    },{signal});
    this.feedback.id='dungeon-map-feedback';this.feedback.setAttribute('role','status');
    const directions=this.directions;directions.className='dungeon-directions';directions.setAttribute('role','group');directions.setAttribute('aria-label','Move player');
    const lootOverlay = el('div');
    lootOverlay.className = 'dungeon-loot-messages';
    lootOverlay.append(this.lootStatus, this.lootHere, this.lootGuide);
    directions.append(this.viewport, lootOverlay);
    for(const [name,dx,dy,arrow] of [['North',0,-1,'↑'],['East',1,0,'→'],['South',0,1,'↓'],['West',-1,0,'←']] as const){
      const button=el('button');button.id=`dungeon-step-${name.toLowerCase()}`;button.type='button';button.setAttribute('aria-label',name);
      const icon=el('span',arrow);icon.className='dungeon-direction-arrow';icon.setAttribute('aria-hidden','true');
      const label=el('span',name[0]);label.setAttribute('aria-hidden','true');
      button.append(icon,label);
      button.addEventListener('click',()=>this.step(dx+dy*(this.map?.width??20), button),{signal});
      this.controls.push({button,name,dx,dy});directions.append(button);
    }
    this.root.append(this.heading,directions,this.adjacentEncounters,this.markerDescription);
    this.controlsRoot.className = 'dungeon-map-controls';
    this.controlsRoot.append(this.feedback,label,keyboardPreference);
    this.resize.observe(this.viewport);
    this.resize.observe(this.grid);
    this.resize.observe(this.heading);
    this.viewport.addEventListener('scroll', () => {
      const left = this.viewport.scrollLeft, top = this.viewport.scrollTop;
      const width = this.viewport.clientWidth, height = this.viewport.clientHeight;
      const clampedLeft = Math.min(this.viewportScroll.left, this.viewport.scrollWidth - width);
      const clampedTop = Math.min(this.viewportScroll.top, this.viewport.scrollHeight - height);
      // A manual pan supersedes a queued follow. A resize that clamps the old offset still follows.
      if (left !== clampedLeft || top !== clampedTop) {
        this.revealPlayerX = this.revealPlayerY = false;
        this.layoutSize = { width, height };
      }
      this.viewportScroll = { left, top };
    }, {signal, passive: true});
    window.addEventListener('resize', () => this.scheduleLayout(false, true), {signal});
    window.visualViewport?.addEventListener('resize', () => this.scheduleLayout(false, true), {signal});
    document.addEventListener('keydown',e => {
      if (this.state?.phase !== 'ready' || !this.root.isConnected || this.root.closest('[hidden]') ||
        this.locked() || document.hidden || e.defaultPrevented || e.isComposing ||
        e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target instanceof HTMLElement && (e.target.isContentEditable ||
        e.target.closest('input, textarea, select, dialog[open], [role="menu"], [role="listbox"], [role="combobox"]'))) return;
      if (e.key.length === 1 && !wasd.checked) return;
      const width = this.map?.width ?? 20;
      const offsets = new Map([['ArrowUp', -width], ['w', -width], ['ArrowRight', 1], ['d', 1],
        ['ArrowDown', width], ['s', width], ['ArrowLeft', -1], ['a', -1]]);
      const delta = offsets.get(e.key);
      if (delta === undefined) return;
      e.preventDefault();
      if (!e.repeat) this.step(delta);
    },{signal});
  }
  dispose() { this.live = false; clearTimeout(this.feedbackTimer); this.abort.abort(); this.resize.disconnect(); cancelAnimationFrame(this.layoutFrame); }
  private rankedShop = false;
  render(state: DungeonState, map: GeneratedMap, lootStatus: string, rankedShop = false) {
    this.rankedShop = rankedShop;
    const moved = !this.state || this.map !== map || currentFloor(this.state).position !== currentFloor(state).position;
    const refit = !this.state || this.map !== map || this.state.phase !== state.phase || this.layoutParent !== this.root.parentElement;
    this.layoutParent = this.root.parentElement;
    if (this.lootStatus.textContent !== lootStatus) this.lootStatus.textContent = lootStatus;
    this.state = state; this.map = map; this.draw(moved && !refit); this.scheduleLayout(moved, refit);
  }
  /** Establish the map height after the surrounding HUD mounts, before controls can take focus. */
  fitPendingViewport() {
    if (this.layoutDirty && this.root.isConnected) {
      this.layoutDirty = false;
      this.fitViewport();
    }
  }
  /** Fit controls to the visible screen; scroll only the map window when following movement. */
  private scheduleLayout(reveal: boolean, refit = false) {
    this.revealPlayerX ||= reveal;
    this.revealPlayerY ||= reveal;
    this.layoutDirty ||= refit;
    if (!this.live || this.layoutFrame) return;
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = 0;
      if (!this.live) return;
      if (!this.root.isConnected || this.root.closest('[hidden]')) {
        this.layoutSize = { width: 0, height: 0 };
        this.layoutGeometry = null;
        this.layoutDirty = true;
        return;
      }
      if (this.layoutDirty || !this.layoutGeometry) {
        this.layoutDirty = false;
        this.fitViewport();
      }
      const followX = this.revealPlayerX, followY = this.revealPlayerY;
      if ((!followX && !followY) || !this.state || !this.map || !this.layoutGeometry) return;
      this.revealPlayerX = this.revealPlayerY = false;
      const position = currentFloor(this.state).position, geometry = this.layoutGeometry;
      const left = geometry.left + position % this.map.width * geometry.columnStride;
      const top = geometry.top + Math.floor(position / this.map.width) * geometry.rowStride;
      const margin = Math.max(geometry.cellWidth, geometry.cellHeight);
      let { left: scrollLeft, top: scrollTop } = this.viewportScroll;
      // Ordinary visible steps use cached geometry instead of flushing the freshly updated HUD layout.
      if (followX && left - margin < scrollLeft) scrollLeft = left - margin;
      else if (followX && left + geometry.cellWidth + margin > scrollLeft + geometry.width) scrollLeft = left + geometry.cellWidth + margin - geometry.width;
      if (followY && top - margin < scrollTop) scrollTop = top - margin;
      else if (followY && top + geometry.cellHeight + margin > scrollTop + geometry.height) scrollTop = top + geometry.cellHeight + margin - geometry.height;
      scrollLeft = Math.max(0, Math.min(geometry.maxLeft, scrollLeft));
      scrollTop = Math.max(0, Math.min(geometry.maxTop, scrollTop));
      if (scrollLeft !== this.viewportScroll.left || scrollTop !== this.viewportScroll.top) {
        this.viewportScroll = { left: scrollLeft, top: scrollTop };
        this.viewport.scrollTo({ left: scrollLeft, top: scrollTop, behavior: 'instant' });
      }
    });
  }
  /** Geometry changes are observed separately from movement; duplicate notifications preserve manual panning. */
  private fitViewport() {
    if (!this.map) return;
    const screen = this.root.closest<HTMLElement>('#dungeon-screen');
    if (!screen) return;
    if (screen !== this.layoutScreen) {
      if (this.layoutScreen) this.resize.unobserve(this.layoutScreen);
      this.layoutScreen = screen; this.resize.observe(screen);
    }
    const header = screen.querySelector<HTMLElement>(':scope > .dungeon-header');
    if (header !== this.layoutHeader) {
      if (this.layoutHeader) this.resize.unobserve(this.layoutHeader);
      this.layoutHeader = header;
      if (header) this.resize.observe(header);
    }
    const frame = this.directions.getBoundingClientRect(), screenBounds = screen.getBoundingClientRect();
    const visible = window.visualViewport;
    const bottom = Math.min(screenBounds.bottom, visible ? visible.offsetTop + visible.height : innerHeight);
    const padding = parseFloat(getComputedStyle(screen).paddingBottom);
    const gap = parseFloat(getComputedStyle(this.directions).rowGap);
    const rails = this.controls[0].button.offsetHeight + this.controls[2].button.offsetHeight + 2 * gap;
    // Including outer scroll keeps the size stable while inspecting secondary panels.
    const available = Math.max(64, Math.floor(bottom - frame.top - screen.scrollTop - padding - rails));
    const height = `${available}px`;
    if (this.viewport.style.getPropertyValue('--dungeon-map-max-height') !== height) {
      this.viewport.style.setProperty('--dungeon-map-max-height', height);
    }
    const size = { width: this.viewport.clientWidth, height: this.viewport.clientHeight };
    // Resize notifications can arrive after a player has started inspecting the map.
    // Follow once for an actual size change, not again for a delayed duplicate event.
    // A delayed height adjustment must not undo a horizontal pan, or vice versa.
    this.revealPlayerX ||= size.width !== this.layoutSize.width;
    this.revealPlayerY ||= size.height !== this.layoutSize.height;
    this.layoutSize = size;
    const grid = this.grid.getBoundingClientRect(), view = this.viewport.getBoundingClientRect();
    const style = getComputedStyle(this.grid);
    const borderLeft = parseFloat(style.borderLeftWidth), borderTop = parseFloat(style.borderTopWidth);
    const columnGap = parseFloat(style.columnGap), rowGap = parseFloat(style.rowGap);
    const columnStride = (grid.width - borderLeft - parseFloat(style.borderRightWidth) + columnGap) / this.map.width;
    const rowStride = (grid.height - borderTop - parseFloat(style.borderBottomWidth) + rowGap) / this.map.height;
    this.viewportScroll = { left: this.viewport.scrollLeft, top: this.viewport.scrollTop };
    this.layoutGeometry = {
      ...size,
      left: grid.left - view.left - this.viewport.clientLeft + this.viewportScroll.left + borderLeft,
      top: grid.top - view.top - this.viewport.clientTop + this.viewportScroll.top + borderTop,
      cellWidth: columnStride - columnGap, cellHeight: rowStride - rowGap, columnStride, rowStride,
      maxLeft: this.viewport.scrollWidth - size.width, maxTop: this.viewport.scrollHeight - size.height,
    };
  }
  private step(delta: number, invoker: HTMLElement = this.grid) {
    if (!this.live || !this.state || !this.map || this.locked() || document.hidden) return;
    const floor = currentFloor(this.state), destination = floor.position + delta;
    // Send an invalid sentinel at row wrap so authoritative rejection supplies feedback.
    const cell = neighbors(floor.position, this.map.width, this.map.height).includes(destination) ? destination : -1;
    this.requestStep(this.state, this.map.width, cell, invoker);
  }
  private requestStep(state: DungeonState, width: number, destination: number, invoker: HTMLElement) {
    const { id, depth, revision } = state;
    const floor = currentFloor(state), contact = dungeonContactAt(floor, destination, width);
    this.move({ id, depth, revision, destination }, invoker,
      contact ? { title: 'Enter encounter?', message: dungeonContactLabel(floor, contact.encounterSlot) }
        : armedTrapAt(floor, destination) && { title: 'Step on the trap?', message: TRAP_HARM });
  }
  private updateKeyboardLabel() {
    if (!this.state || !this.map) return;
    const position = currentFloor(this.state).position, width = this.map.width;
    const keys = this.wasd.checked ? 'Arrow or WASD keys' : 'Arrow keys';
    const label = `Floor ${this.state.depth} map. Player row ${Math.floor(position / width) + 1}, column ${position % width + 1}. ${keys} move one cell.`;
    if (this.grid.getAttribute('aria-label') !== label) this.grid.setAttribute('aria-label', label);
  }
  private draw(stepping: boolean) {
    if (!this.live || !this.state || !this.map) return;
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && (this.root.contains(active) || this.controlsRoot.contains(active)) ? active : null;
    const s = this.state, f = currentFloor(s), map = this.map, grid=this.grid;
    const biome = BIOMES.find(b => b.version === f.descriptor.biome)!;
    const heading=`Explore ${biome.label} · Floor ${s.depth}`;
    if(this.heading.textContent!==heading)this.heading.textContent=heading;
    this.updateKeyboardLabel();
    for (const [property, value] of [['--dungeon-map-columns', String(map.width)], ['--dungeon-map-rows', String(map.height)]]) {
      if (grid.style.getPropertyValue(property) !== value) grid.style.setProperty(property, value);
    }
    if(grid.dataset.position!==String(f.position))grid.dataset.position=String(f.position);
    if(grid.dataset.biome!==biome.id)grid.dataset.biome=biome.id;
    const revealed = new Set(f.exploration.revealed);
    const sight = new Set(currentSight(f.position, map));
    const piles = dungeonLootPiles(f);
    const shownLoot = new Map([...piles].filter(([cell]) => revealed.has(cell)));
    const showUpstairs = s.depth > 1 && revealed.has(f.descriptor.upstairs);
    const showDownstairs = dungeonStairStatus(s, 'descend') === 'available' && revealed.has(f.descriptor.downstairs);
    const cleared=clearedDungeonSlots(f);
    const activeSlot = f.exploration.version === 'exploration-v2' ? f.exploration.active
      : s.phase === 'reward' ? f.completed - 1 : s.phase === 'battle' ? f.completed : null;
    const markerDescriptions: string[] = [];
    const location = (cell: number) => `row ${Math.floor(cell / map.width) + 1}, column ${cell % map.width + 1}`;
    if (showUpstairs) markerDescriptions.push(`Upstairs at ${location(f.descriptor.upstairs)}.`);
    const shownPois = f.exploration.pois.filter(poi => {
      const cell = poiCell(poi, map.width);
      return cleared.includes(poi.encounterSlot) ? revealed.has(cell) : sight.has(cell);
    });
    for (const poi of shownPois) {
      const cell = poiCell(poi, map.width);
      const slot = poi.encounterSlot;
      const status = slot === activeSlot && s.phase === 'reward' ? 'Reward pending'
        : cleared.includes(slot) ? 'Cleared'
        : s.phase === 'defeat' ? 'Unavailable after defeat'
        : slot === activeSlot && s.phase === 'battle' ? 'In battle' : 'Available';
      markerDescriptions.push(`${dungeonEncounterLabel(s, slot)} at ${location(cell)}. ${status}.`);
    }
    for (const [cell, contents] of shownLoot) {
      markerDescriptions.push(`Loot at ${location(cell)}: ${dungeonLootContents(contents)}.${cell === f.position ? ' Beneath the party.' : ''}`);
    }
    const nodes = (f.nodes ?? []).filter(node => revealed.has(node.cell)).map((node): SeenNode => ({ ...node, status: hasContents(node) ? 'node' : 'gathered' }));
    const sites = new Map<number, MapSite>([...discoveredSites(f), ...nodes].map(site => [site.cell, site]));
    const shop = s.shops || this.rankedShop ? shopLocation(f) : null;
    const seenShop = shop !== null && revealed.has(shop);
    if (seenShop) sites.set(shop, { status: 'shop', cell: shop });
    const workshop = s.workshops ? workshopLocation(f) : null;
    const seenWorkshop = workshop !== null && revealed.has(workshop);
    if (seenWorkshop) sites.set(workshop, { status: 'workshop', cell: workshop });
    for (const [cell, site] of sites) markerDescriptions.push(`${GROUND_LABELS[site.status]} at ${location(cell)}${site.status === 'node' ? `: ${dungeonLootContents([site])}` : ''}.`);
    if (showDownstairs) markerDescriptions.push(`Downstairs at ${location(f.descriptor.downstairs)}.`);
    const description = markerDescriptions.join(' ') || 'No visible encounters, loot or discovered stairs.';
    if (this.markerDescription.textContent !== description) this.markerDescription.textContent = description;
    const siteHere = sites.get(f.position);
    const groundHere: readonly LootContent[] = siteHere?.status === 'open' ? [{ ...siteHere, remaining: 1 }] : siteHere?.status === 'node' ? [siteHere] : [];
    const beneathParty = groundHere.length ? [...piles.get(f.position) ?? [], ...groundHere] : piles.get(f.position);
    const collectable = [...shownLoot.size ? ['◆ Loot'] : [], ...nodes.some(node => node.status === 'node') ? [`✿ ${GROUND_LABELS.node}`] : []];
    const guide = [collectable.length ? `${collectable.join(' · ')} · Step onto it to collect what fits.` : '',
      seenWorkshop ? (workshop === f.position ? 'Workshop here · Choose Craft at workshop.' : 'W · Step onto the workshop to craft.') : '',
      seenShop ? (shop === f.position ? 'Shop here · Choose Trade at shop.' : 'S · Step onto the shop to trade materials.') : '']
      .filter(Boolean).join(' ');
    if (this.lootGuide.textContent !== guide) this.lootGuide.textContent = guide;
    this.lootGuide.toggleAttribute('hidden', !guide || !!beneathParty || !!this.lootStatus.textContent);
    this.lootHere.toggleAttribute('hidden', !beneathParty);
    const contentsHere = beneathParty ? `Loot here: ${dungeonLootContents(beneathParty)}. Items stay on the ground until they fit in your inventory.` : '';
    if (this.lootHere.textContent !== contentsHere) this.lootHere.textContent = contentsHere;
    const pois=new Map([...shownPois].sort((a,b)=>Number(cleared.includes(b.encounterSlot))-Number(cleared.includes(a.encounterSlot))).map(p=>[poiCell(p,map.width),p]));
    const total=map.width*map.height;
    // On long floors undiscovered terrain is a repeated fog tile, without a DOM node per tile.
    const sparse = total > 4096;
    const prior = this.visual;
    const remount = grid.classList.contains('sparse-floor') !== sparse ||
      (sparse ? prior?.map !== map : this.cells.length !== total || grid.children.length !== total);
    if (remount) {
      grid.classList.toggle('sparse-floor', sparse);
      const fragment = document.createDocumentFragment();
      this.cells.length = 0;
      this.terrainCells.clear();
      this.fallbackCells.clear();
      if (!sparse) for (let i = 0; i < total; i++) {
        const cell = this.createCell(i);
        this.cells[i] = cell;
        fragment.append(cell);
      }
      grid.replaceChildren(fragment);
    }
    const rebuild = remount || !prior || prior.map !== map || prior.biome !== biome.id;
    const patchSeed = rebuild ? floorPatchSeed(map.seed, biome.version) : prior.patchSeed;
    const markers=[f.position,f.descriptor.upstairs,f.descriptor.downstairs,...pois.keys(),...shownLoot.keys(),...sites.keys()];
    const dirty=new Set<number>(),artDirty=new Set<HTMLElement>();
    if(rebuild) {
      if (sparse) for (const i of [...revealed, ...sites.keys()]) dirty.add(i);
      else for(let i=0;i<total;i++)dirty.add(i);
    }
    else if(prior) {
      for(const index of markers)dirty.add(index);
      for(const index of prior.markers)dirty.add(index);
      for(const index of revealed)if(!prior.revealed.has(index))dirty.add(index);
      for(const index of prior.revealed)if(!revealed.has(index))dirty.add(index);
      // Even where the two sight footprints overlap, distance to the lantern can change.
      for(const index of sight)dirty.add(index);
      for(const index of prior.sight)dirty.add(index);
    }
    for(const i of dirty) {
      const known = revealed.has(i), open = map.cells[i] === 1;
      let cell = this.cells[i];
      const site = sites.get(i);
      // Scouting can mark a tile the party has not seen.
      if (sparse && !known && !site) {
        if (cell) {
          this.terrainCells.delete(cell);
          this.fallbackCells.delete(cell);
          cell.remove();
          delete this.cells[i];
        }
        continue;
      }
      if (!cell) {
        cell = this.createCell(i);
        cell.style.gridColumnStart = String(1 + i % map.width);
        cell.style.gridRowStart = String(1 + Math.floor(i / map.width));
        this.cells[i] = cell;
        grid.append(cell);
      }
      const terrainClass = open ? 'explore-open' : 'explore-wall';
      const className = known ? terrainClass + (sight.has(i) ? '' : ' explore-remembered') : 'explore-hidden';
      if(cell.className!==className)cell.className=className;
      let text='', poi: string | undefined;
      const loot = shownLoot.get(i);
      if(known){
        const terrain=`${biome.id}-${open?'open':'blocked'}`;
        if (rebuild || cell.dataset.terrain !== terrain) {
          cell.dataset.patch = floorPatch(patchSeed, i % map.width, Math.floor(i / map.width));
        }
        if(cell.dataset.terrain!==terrain){cell.dataset.terrain=terrain;artDirty.add(cell);}
        this.terrainCells.add(cell);
        const stair = showDownstairs && i === f.descriptor.downstairs ? '↓'
          : showUpstairs && i === f.descriptor.upstairs ? '↑' : '';
        const marker = pois.get(i);
        poi = marker?.id;
        const encounter = marker && (cleared.includes(marker.encounterSlot)
          ? 'cleared' : f.descriptor.encounters[marker.encounterSlot].selection.kind);
        text = dungeonCellMarker(stair, encounter, Boolean(loot), site?.status);
      } else if(cell.dataset.terrain!==undefined) {
        delete cell.dataset.terrain;cell.style.backgroundImage='';this.terrainCells.delete(cell);this.fallbackCells.delete(cell);
        delete cell.dataset.patch;
      }
      if (!known && site) text = dungeonCellMarker('', undefined, false, site.status);
      if (cell.dataset.site !== site?.status) {
        if (site) cell.dataset.site = site.status;
        else delete cell.dataset.site;
      }
      const distance = Math.abs(i % map.width - f.position % map.width)
        + Math.abs(Math.floor(i / map.width) - Math.floor(f.position / map.width));
      const light = known && sight.has(i) ? lanternBands[distance] : undefined;
      if (cell.dataset.light !== light) {
        if (light) cell.dataset.light = light;
        else delete cell.dataset.light;
      }
      if(i===f.position)text='●';
      if(cell.textContent!==text)cell.textContent=text;
      if (loot) {
        const count = String(loot.length);
        if (cell.dataset.loot !== count) cell.dataset.loot = count;
        if (text !== '◆') cell.dataset.lootOverlay = 'true';
        else delete cell.dataset.lootOverlay;
      } else {
        delete cell.dataset.loot;
        delete cell.dataset.lootOverlay;
      }
      if(poi===undefined){if(cell.dataset.poi!==undefined)delete cell.dataset.poi;}else if(cell.dataset.poi!==poi)cell.dataset.poi=poi;
      if(i===f.position){if(cell.dataset.player!=='true')cell.dataset.player='true';}else if(cell.dataset.player!==undefined)delete cell.dataset.player;
    }
    this.visual={map,biome:biome.id,patchSeed,revealed,sight,markers};
    const adjacent=neighbors(f.position,map.width,map.height);
    const labels: string[] = [];
    for(const {button,name,dx,dy} of this.controls){
      const destination=f.position+dx+dy*map.width;
      const disabled=s.phase!=='ready'||!adjacent.includes(destination)||!map.cells[destination];
      if(button.disabled!==disabled)button.disabled=disabled;
      if (disabled || !sight.has(destination)) continue;
      const contact = dungeonContactAt(f, destination, map.width);
      if (contact) labels.push(`${name} · ${dungeonContactLabel(f, contact.encounterSlot)}`);
    }
    const list = this.adjacentEncounters;
    if (list.children.length !== labels.length || labels.some((label, i) => list.children[i].textContent !== label)) {
      list.replaceChildren(...labels.map(label => {
        const item = document.createElement('li');
        item.textContent = label;
        return item;
      }));
    }
    list.hidden = !labels.length;
    // Movement only treats newly changed terrain. Style changes and image completion repaint remembered and visible terrain.
    this.paintArt(artDirty, stepping);
    if(focused&&document.activeElement!==focused&&focused.isConnected)focused.focus({preventScroll:true});
  }
  private createCell(index: number): HTMLSpanElement {
    const cell = document.createElement('span');
    cell.dataset.cell = String(index);
    cell.setAttribute('aria-hidden', 'true');
    return cell;
  }
  /** Image completion changes pixels only; never detach active input or scroll targets. */
  private paintArt(cells: Iterable<HTMLElement> = this.terrainCells, stepping = false) {
    if (!this.live || !this.state) return;
    for (const cell of cells) {
      const art = this.treatment(cell.dataset.terrain as Terrain, this.art);
      const background = art.url ? `url("${art.url}")` : '';
      if(cell.style.backgroundImage!==background)cell.style.backgroundImage=background;
      if(art.fallback)this.fallbackCells.add(cell);else this.fallbackCells.delete(cell);
    }
    if(this.grid.dataset.art!==this.art)this.grid.dataset.art=this.art;
    const f = currentFloor(this.state);
    const feedback=`Player cell ${f.position} · In sight ${this.visual?.sight.size ?? 0} · Discovered ${f.exploration.revealed.length}/${(this.map?.width??20)*(this.map?.height??20)} · Visited ${f.exploration.visited.length}. ${this.fallbackCells.size ? 'Artwork loading or unavailable; Simple fallback.' : ''}`;
    this.announce(feedback, stepping);
  }

  private announce(text: string, stepping = false) {
    clearTimeout(this.feedbackTimer);
    if (this.feedback.textContent === text) return;
    // The map label and marker already identify every accepted position.
    // Announce the secondary running totals once the rapid steps settle.
    const publish = () => { this.feedback.textContent = text; };
    if (stepping) this.feedbackTimer = window.setTimeout(publish, 100);
    else publish();
  }
}
