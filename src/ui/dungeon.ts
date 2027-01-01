import { dungeonStairLabel } from './dungeonStairLabel';
import { progressionLabel, type ProgressHero } from '../domain/progression';
import { dungeonCellMarker, DungeonMap, dungeonBiomeLabel } from './dungeonMap';
import { poiCell } from '../domain/exploration';
import { DISARM_ROLL, SITE_LABELS, TRAP_HARM, type ExplorationSite } from '../domain/explorationSites';
import { classGearCatalog, HEALING_DRAUGHT_ID } from '../content/items';
import { dungeonContent } from '../content/dungeon';
import { lessonCatalog } from '../content/lessons';
import { blessingCatalog, type BlessingDef } from '../content/blessings';
import { atWorkshop, atShop, canDisarmTraps, discoveredSites, trapsInReach, availableBlessings, availableLessons, dungeonBoundary, projectDungeonHeroes, floorMap, currentFloor, clearedDungeonSlots, FloorCache, type DungeonItemCommand, type DungeonState } from '../domain/dungeon';
import type { DungeonSession } from '../app/DungeonSession';
import { otherModeHref } from '../app/routes';
import { EQUIPMENT_SLOTS, ITEM_BOUNDS, type ItemDef } from '../content/itemTypes';
import type { HeroId } from '../content/types';
import { preparationItemTarget } from '../domain/items';
import { isStashGear, type KeptGear } from '../domain/keptGear';
import { GEAR_RARITY_LABELS, type GearRarity } from '../content/gearRarity';
import { BattleDialogs } from './dialogs';
import { itemEffectText } from './itemEffectText';
import { publicAssetUrl } from './publicAssetUrl';
import fighterSheet from './dungeonPortraits/fighter.webp?url';
import rangerSheet from './dungeonPortraits/ranger.webp?url';
import mageSheet from './dungeonPortraits/mage.webp?url';
import { dungeonSaveFeedback } from './dungeonSaveFeedback';
import { dungeonHeroCatalog, VAULT_DUNGEON_SLOT } from '../domain/dungeonEncounters';
import { dungeonEncountersRemaining } from '../domain/runStats';
import { launchFeatEntry, pendingFeatLabel, readDungeonFeatEntry, type FeatEntryPort } from './featPickerEntry';
import './dungeon.css';
export const dungeonElement = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '') => { const n = document.createElement(tag); n.textContent = text; return n; };

const sheetPortraits: Record<HeroId, string> = { fighter: fighterSheet, ranger: rangerSheet, mage: mageSheet };
const partyPresentations = new WeakMap<HTMLElement, { key: string; node: HTMLElement; featEntry?: FeatEntryPort }>();

function portrait(name: string, src: string | undefined, size: number) {
  const frame = dungeonElement('span', name[0]);
  frame.className = 'dungeon-portrait';
  frame.setAttribute('aria-hidden', 'true');
  if (src) {
    const img = dungeonElement('img');
    img.alt = '';
    img.width = img.height = size;
    img.addEventListener('error', () => img.remove(), { once: true });
    img.src = src;
    frame.append(img);
  }
  return frame;
}

export type DungeonPresentationSession = Pick<DungeonSession, 'explorationStatus' | 'snapshot' | 'ownsRanked' | 'lootStatus' | 'dispatch'> & {
  readonly hasRankedShop?: boolean;
  /** Only supplied by an opt-in host's validated resting roster. */
  passiveFeats?(heroId: HeroId): readonly string[];
  describeProgression?(hero: ProgressHero): string;
};
export type DungeonPresentationMap = Pick<DungeonMap, 'root' | 'controlsRoot' | 'render' | 'fitPendingViewport'>;
type DungeonPresentationActions =
  | { inspectOnly: true; start?: never; recover?: never; restart?: never; end?: never; materials?: never; shop?: never; workshop?: never; stash?: never }
  | { inspectOnly?: false; tutorial?: boolean; start?: () => void; recover?: () => void; restart?: () => void; end?: (button: HTMLButtonElement) => void; materials?: (button: HTMLButtonElement) => void; shop?: (button: HTMLButtonElement) => void; workshop?: () => void;
      /** Everything in the account stash, including gear this dungeon already holds. */
      stash?: readonly KeptGear[] };
// Derive the next lesson from the saved world, including automatic pickup and reload.
function tutorialHint(s: DungeonState): string {
  const floor = currentFloor(s), cleared = clearedDungeonSlots(floor);
  const exit = floor.descriptor.downstairs;
  const direction = (cell: number) => {
    const width = floor.descriptor.size ?? 20, row = Math.floor(cell / width);
    if (Math.floor(floor.position / width) !== row) return `row ${row + 1}, column ${cell % width + 1}`;
    return cell > floor.position ? 'east →' : 'west ←';
  };
  if (!cleared.includes(0)) {
    const normal = poiCell(floor.exploration.pois[0]);
    if (floor.position === exit - 4) return 'Scouts cleared one marker. Tap → or use Arrow Right to approach N (Normal).';
    return `Step toward N (Normal) · ${direction(normal)}. Read the label, then Confirm or Cancel.`;
  }
  if (!cleared.includes(2)) {
    const drop = floor.loot?.find(item => item.slot === 0 && item.remaining);
    if (drop) return `Victory restores 25% of missing HP. Step onto ◆ · ${direction(drop.cell)} for a Healing Draught.`;
    const guardian = `G (Guardian) · ${direction(poiCell(floor.exploration.pois[2]))}`;
    if (s.ownership.consumables.some(item => item.itemId === HEALING_DRAUGHT_ID))
      return `Victory restores 25% of missing HP. Use a Healing Draught in Owned items if hurt, then face ${guardian}.`;
    return `Defeat ${guardian} to unlock the stairs.`;
  }
  return floor.position === exit ? 'Stairs unlocked. Step off and back onto ↓ to finish.'
    : `Stairs unlocked! Walk onto ↓ · ${direction(exit)} to finish. Loot is optional.`;
}

export function renderDungeon(root: HTMLElement, s: DungeonState, session: DungeonPresentationSession, dialogs: BattleDialogs,
  actions: DungeonPresentationActions,
  cache: FloorCache, mapView: DungeonPresentationMap, tools: HTMLElement, featEntry?: FeatEntryPort) {
  const active = root.contains(document.activeElement) ? document.activeElement : null;
  const focusId = active?.id;
  const el = dungeonElement, floor = currentFloor(s);
  const tutorial = !actions.inspectOnly && actions.tutorial;
  const titleText = tutorial ? 'Dungeon tutorial · Forest' : s.phase === 'defeat' ? `Dungeon defeat · ${dungeonBiomeLabel(s)} · Floor ${s.depth}` : `Dungeon · Floor ${s.depth} · ${dungeonBiomeLabel(s)}`;
  let header=root.querySelector<HTMLElement>(':scope > .dungeon-header');
  let play=root.querySelector<HTMLElement>(':scope > .dungeon-play');
  let sidebar=play?.querySelector<HTMLElement>('.dungeon-sidebar');
  let after=root.querySelector<HTMLElement>(':scope > .dungeon-secondary');
  let saveNote=root.querySelector<HTMLElement>(':scope > .dungeon-save-note');
  const openPanels = new Set([...after?.querySelectorAll('details[open]') ?? []].map(panel => panel.id));
  if (!header || !play || !sidebar || !after || !saveNote || mapView.root.parentElement !== play) {
    header=el('header');header.className='dungeon-header';
    play=el('div');play.className='dungeon-play';
    sidebar=el('div');sidebar.className='dungeon-sidebar';
    after=el('div');after.className='dungeon-secondary';
    saveNote=el('p');saveNote.className='dungeon-save-note';saveNote.setAttribute('aria-hidden','true');
    play.append(mapView.root,sidebar,mapView.controlsRoot);
    root.replaceChildren(header,play,after,tools,saveNote);
  }
  // Keep the map and host tools mounted to retain their state and focus.
  for (const child of [...root.children]) if (child !== header && child !== play && child !== after && child !== tools && child !== saveNote) child.remove();
  // Keep the live region connected while its text changes.
  let status = header.querySelector<HTMLElement>(':scope > .dungeon-status');
  if (!status) {
    status=el('p');status.className='dungeon-status';status.setAttribute('role','status');
    status.setAttribute('aria-live','polite');status.setAttribute('aria-atomic','true');
    header.append(status);
  }
  const previousTitle=header.querySelector<HTMLHeadingElement>(':scope > h1');
  let title=previousTitle;
  // Ordinary movement retains the header; real title transitions keep the focus restoration below.
  if(!title||title.textContent!==titleText){
    title=el('h1',titleText);title.id='dungeon-title';title.tabIndex=-1;
    if(previousTitle)previousTitle.replaceWith(title);else header.prepend(title);
  }
  const previousProgress=header.querySelector<HTMLUListElement>(':scope > #dungeon-progress');
  for(const child of [...header.children])if(child!==title&&child!==status&&child!==previousProgress)child.remove();
  const statusText=session.explorationStatus,feedback=dungeonSaveFeedback(statusText);
  const quietSave=feedback==='local',rankedSave=feedback==='ranked';
  let rankedNote = mapView.root.querySelector<HTMLElement>(':scope > .dungeon-ranked-save-note');
  if (!rankedNote) {
    rankedNote = el('p');rankedNote.className = 'dungeon-ranked-save-note';rankedNote.setAttribute('aria-hidden','true');
    mapView.root.append(rankedNote);
  }
  rankedNote.hidden = !rankedSave;
  if (rankedSave && rankedNote.textContent !== statusText) rankedNote.textContent = statusText;
  status.classList.toggle('dungeon-status-quiet',quietSave||rankedSave||!statusText);
  if(status.textContent!==statusText)status.textContent=statusText;
  if(saveNote.hidden===quietSave)saveNote.hidden=!quietSave;
  if(quietSave&&saveNote.textContent!==statusText)saveNote.textContent=statusText;
  const progress=previousProgress??el('ul');
  if(!previousProgress){
    progress.id='dungeon-progress';progress.setAttribute('aria-label','Floor progress');
    for(const id of ['dungeon-encounter-progress','dungeon-vault-progress','dungeon-stair-descend','dungeon-stair-ascend']){const item=el('li');item.id=id;progress.append(item);}
  }
  if(progress.previousElementSibling!==title)title.after(progress);
  // Update rows in place so ordinary movement keeps the header mounted.
  const progressRow=(id:string,text:string)=>{const item=progress.querySelector<HTMLElement>(`#${id}`)!;if(item.textContent!==text)item.textContent=text;};
  const remaining = dungeonEncountersRemaining(floor);
  const optionalVault = floor.descriptor.encounters[VAULT_DUNGEON_SLOT] !== undefined;
  if (tutorial) progress.setAttribute('aria-live', 'polite');
  progressRow('dungeon-encounter-progress', tutorial ? tutorialHint(s) : `Encounters: ${3 - remaining} / 3 cleared`);
  progress.querySelector<HTMLElement>('#dungeon-vault-progress')!.hidden = !optionalVault;
  if (optionalVault) {
    progressRow('dungeon-vault-progress', `Optional vault ${clearedDungeonSlots(floor).includes(VAULT_DUNGEON_SLOT) ? 'cleared' : 'available'}`);
  }
  for (const direction of ['descend', 'ascend'] as const) {
    progressRow(`dungeon-stair-${direction}`, dungeonStairLabel(s, direction));
  }
  progress.querySelector<HTMLElement>('#dungeon-stair-ascend')!.hidden = !!tutorial;
  const feats = readDungeonFeatEntry(featEntry, s, () => session.ownsRanked(s));
  const latestFeats = () => {
    if (!featEntry) return null;
    const current = session.snapshot;
    return current.id === s.id ? readDungeonFeatEntry(featEntry,current,()=>session.ownsRanked(current)) : null;
  };
  const returnToParty = (id: string, hero?: HeroId) => root.querySelector<HTMLElement>(`#${id}`) ??
    (hero && root.querySelector<HTMLElement>(`#dungeon-hero-${hero}`)) ??
    root.querySelector<HTMLElement>('#dungeon-feat-party') ?? root.querySelector<HTMLElement>('#dungeon-hero-fighter');
  const openFeats = (id: string, hero?: HeroId) => {
    if (featEntry) launchFeatEntry(dialogs,featEntry,latestFeats,()=>returnToParty(id,hero),hero);
  };
  // Session snapshots are cloned, so compare the values used by cards and sheet handlers.
  // Keep unchanged portraits mounted during movement; revision-bound actions below stay fresh.
  const partyKey=JSON.stringify([s.id,s.phase,s.encounterPolicy,s.party,s.ownership,s.lessons,s.blessings,
    s.activeBattle?.units.filter(unit=>unit.side==='player').map(unit=>[unit.defId,unit.hp]),
    feats?.offers.map(({heroId,remaining})=>[heroId,remaining])]);
  const previousParty=partyPresentations.get(sidebar);
  const keepParty=previousParty?.key===partyKey&&previousParty.node.parentElement===sidebar&&previousParty.featEntry===featEntry;
  for(const child of [...sidebar.children])if(!keepParty||child!==previousParty.node)child.remove();
  const itemTargets = new Map([...after.querySelectorAll('select')].map(select => [select.id, select.value]));
  const previousInventory = after.querySelector<HTMLDetailsElement>('#dungeon-inventory');
  const disclosure = (id: string, label: string) => {
    const panel = el('details'), summary = el('summary', label);
    panel.id = id;
    panel.className = 'slab';
    panel.open = openPanels.has(id);
    summary.id = `${id}-summary`;
    panel.append(summary);
    return panel;
  };
  const button = (label: string, run: (button: HTMLButtonElement) => void, disabled = false, id?: string, harm = false) => {
    const b=el('button',label);b.type='button';b.disabled=disabled;if(id)b.id=id;if(harm)b.className='tile-harm';b.onclick=()=>run(b);return b;
  };
  const review = (label: string, command: DungeonItemCommand) => dialogs.showChoices('Review item choice', label,[
    {id:'dungeon-item-confirm',label:'Confirm',run:async()=>{await session.dispatch(command);root.querySelector<HTMLElement>('h1')?.focus();}},
    {id:'dungeon-item-cancel',label:'Cancel',run:()=>root.querySelector<HTMLElement>('h1')?.focus()},
  ]);

  mapView.render(s,floorMap(floor.descriptor, cache),session.lootStatus,session.hasRankedShop);
  const canEnter=s.phase==='ready'&&floor.exploration.pois.some(p=>!clearedDungeonSlots(floor).includes(p.encounterSlot)&&floor.position===poiCell(p, floor.descriptor.size ?? 20));
  if(canEnter&&actions.start)sidebar.prepend(button('Enter encounter',actions.start,false,'dungeon-start-encounter'));
  const { catalog } = dungeonContent, items = classGearCatalog;
  if(!keepParty){
  const party = el('section');
  party.className = 'dungeon-party slab';
  party.setAttribute('aria-label', 'Party');
  const roster = el('div');
  roster.className = 'dungeon-roster';
  party.append(el('h2', 'Party'), roster);
  if (feats) {
    const launch=button('Choose feats',()=>openFeats('dungeon-feat-party'),false,'dungeon-feat-party');
    launch.setAttribute('aria-haspopup','dialog');
    party.append(el('p',pendingFeatLabel(feats.pending)),launch);
  }
  const rosterMembers = s.party.map(hero => {
    const { heroId, maxHp } = hero;
    const name = heroId[0].toUpperCase() + heroId.slice(1);
    const hp = s.activeBattle ? s.activeBattle.units.find(unit => unit.side === 'player' && unit.defId === heroId)?.hp ?? 0 : hero.hp;
    const condition = hp === 0 ? 'Defeated' : hp < maxHp ? 'Injured' : '';
    return { hero, name, hp, condition, hpLabel: `${hp}/${maxHp} HP` };
  });
  const showHeroSheet = (index: number, invokerId: string) => {
    const { hero, name, condition, hpLabel } = rosterMembers[index];
    const { heroId } = hero;
    const stats = projectDungeonHeroes(s, dungeonHeroCatalog(s.encounterPolicy, catalog)).heroes[heroId].stats;
    const sheet = el('div');
    sheet.className = 'dungeon-sheet';
    const details = el('dl');
    details.append(
      el('dt', 'Health'), el('dd', condition ? `${hpLabel} · ${condition}` : hpLabel),
      el('dt', 'Accuracy'), el('dd', String(stats.accuracy)),
      el('dt', 'Armor class'), el('dd', String(stats.armorClass)),
      el('dt', 'Will'), el('dd', String(stats.will)),
    );
    sheet.append(portrait(name, sheetPortraits[heroId], 96), details, el('p', session.describeProgression?.(hero) ?? progressionLabel(hero)));
    const learned = featEntry?.learnedLabel?.(heroId);
    if (learned) sheet.append(el('p', learned));
    for (const lesson of s.lessons ?? []) if (lesson.heroId === heroId) {
      const { label, effect } = lessonCatalog[lesson.id];
      sheet.append(el('p', `Lesson: ${label}. ${effect}`));
    }
    for (const id of s.blessings ?? []) if (blessingCatalog[id].stat) sheet.append(el('p', `${blessingCatalog[id].label}: ${blessingCatalog[id].effect}`));
    const passives = session.passiveFeats?.(heroId);
    if (passives?.length) {
      const list = el('section');
      list.className = 'dungeon-passives';
      list.append(el('h3', 'Passive feats: '));
      for (const detail of passives) {
        const row = el('p');
        const end = detail.indexOf(': ');
        if (end < 0) row.textContent = detail;
        else row.append(el('strong', detail.slice(0, end + 1)), el('span', detail.slice(end + 1)));
        list.append(row);
      }
      sheet.append(list);
    }
    const equipment = el('section');
    equipment.className = 'dungeon-sheet-equipment';
    equipment.setAttribute('aria-label', 'Equipment');
    const slots = el('dl');
    for (const [slot, label] of Object.entries(EQUIPMENT_SLOTS)) {
      if (slot !== 'charm' && !s.classGear) continue;
      const assignment = s.ownership.assignments.find(entry => entry.heroId === heroId && entry.slot === slot);
      const instance = s.ownership.equipment.find(entry => entry.instanceId === assignment?.instanceId);
      const item = instance && items[instance.itemId];
      const value = item?.kind === 'equipment'
        ? `${item.label} · ${itemEffectText(item)}`
        : 'Empty';
      slots.append(el('dt', label), el('dd', value));
    }
    equipment.append(el('h3', 'Equipment'), slots);
    sheet.append(equipment);
    const heroPicks=latestFeats()?.offers.find(offer=>offer.heroId===heroId)?.remaining;
    if (heroPicks) {
      const launch=button(`Choose ${name} feat`,()=>openFeats(invokerId,heroId));
      launch.setAttribute('aria-haspopup','dialog');
      sheet.append(el('p',pendingFeatLabel(heroPicks)),launch);
    }
    const count = rosterMembers.length;
    dialogs.showChoices(`${name} character sheet`, sheet, [
      { id: 'dungeon-sheet-previous', label: 'Previous hero', keepOpen: true,
        run: () => showHeroSheet((index + count - 1) % count, invokerId) },
      { id: 'dungeon-sheet-next', label: 'Next hero', keepOpen: true,
        run: () => showHeroSheet((index + 1) % count, invokerId) },
      { id: 'dungeon-sheet-close', label: 'Close', run: () => {} },
    ], () => {}, { focusTitle: true, returnFocus: () => root.querySelector<HTMLElement>(`#${invokerId}`) });
  };
  for (const [index, { hero, name, hp, condition, hpLabel }] of rosterMembers.entries()) {
    const { heroId, maxHp } = hero;
    const id = `dungeon-hero-${heroId}`;
    const card = el('div');
    card.className = 'dungeon-hero';
    const inspect = button(name, () => showHeroSheet(index, id), false, id);
    inspect.setAttribute('aria-haspopup', 'dialog');
    const thumbnail = catalog.assets[catalog.heroes[heroId].portraitAssetId]?.runtimePath;
    inspect.prepend(portrait(name, thumbnail ? publicAssetUrl(thumbnail) : undefined, 48));
    const health = el('meter');
    health.min = 0;
    health.max = maxHp;
    health.value = hp;
    health.setAttribute('aria-label', `${name} health`);
    health.setAttribute('aria-valuetext', `${hp} of ${maxHp} hit points${condition ? `, ${condition.toLowerCase()}` : ''}`);
    card.append(inspect, health, el('span', hpLabel));
    if (condition) card.append(el('span', condition));
    const heroPicks=feats?.offers.find(offer=>offer.heroId===heroId)?.remaining;
    if (heroPicks) card.append(el('span',pendingFeatLabel(heroPicks)));
    roster.append(card);
  }
  sidebar.append(party);
  partyPresentations.set(sidebar,{key:partyKey,node:party,featEntry});
  }
  if (actions.workshop && atWorkshop(s)) {
    const craft = button('Craft at workshop', actions.workshop, false, 'dungeon-workshop');
    craft.setAttribute('aria-haspopup', 'dialog');
    sidebar.prepend(craft);
  }
  if ((s.shops || session.hasRankedShop) && actions.shop && atShop(s)) {
    const merchant = button('Trade at shop', actions.shop, false, 'dungeon-shop');
    merchant.setAttribute('aria-haspopup', 'dialog');
    sidebar.prepend(merchant);
  }
  if (floor.sites && !actions.inspectOnly && s.phase === 'ready') {
    const known = new Map<ExplorationSite['status'], number>();
    for (const { status } of discoveredSites(floor)) known.set(status, (known.get(status) ?? 0) + 1);
    const notes = [...known].map(([status, count]) => `${dungeonCellMarker('', undefined, false, status)} ${SITE_LABELS[status]}${count > 1 ? ` ×${count}` : ''}`);
    if (notes.length || floor.scouted) {
      const line = el('p', `Scouting notes: ${notes.join(' · ') || 'nothing hidden on this floor.'}`);
      line.className = 'dungeon-scouting-notes';
      sidebar.append(line);
    }
    const focus = () => root.querySelector<HTMLElement>('h1')?.focus();
    if (!floor.scouted) sidebar.append(button('Scout floor', async () => {
      await session.dispatch({ ...dungeonBoundary(s), type: 'scoutFloor' }); focus();
    }, false, 'dungeon-scout'));
    const width = floorMap(floor.descriptor, cache).width;
    const directions = new Map([[-width, 'north'], [1, 'east'], [width, 'south'], [-1, 'west']]);
    for (const { id, cell } of trapsInReach(s)) {
      const direction = directions.get(cell - floor.position)!;
      if (!canDisarmTraps(s)) { sidebar.append(el('p', `Trap to the ${direction}. Only a living Ranger can disarm it.`)); continue; }
      const launch = button(`Disarm trap ${direction}`, () => dialogs.showChoices('Disarm the trap?',
        `The Ranger rolls a d20 and needs ${DISARM_ROLL} or more. On a lower roll the trap goes off. ${TRAP_HARM} You get one try.`, [
          { id: 'dungeon-disarm-confirm', label: 'Disarm', run: async () => { await session.dispatch({ ...dungeonBoundary(s), type: 'disarmTrap', siteId: id }); focus(); } },
          { id: 'dungeon-disarm-cancel', label: 'Cancel', run: focus },
        ], focus), false, `dungeon-disarm-${direction}`);
      launch.setAttribute('aria-haspopup', 'dialog');
      sidebar.append(launch);
    }
  }
  if (!actions.inspectOnly) for (const lesson of availableLessons(s)) {
    const { id, label, effect, sourceLabel, heroes } = lesson;
    const launch = button(`Learn ${label}`, () => {
      const focus = () => root.querySelector<HTMLElement>('h1')?.focus();
      const learners = s.party.filter(hero => hero.hp > 0 && heroes.some(heroId => heroId === hero.heroId));
      dialogs.showChoices(`Learn ${label}?`, `Learned from ${sourceLabel}. ${effect} ` + (learners.length
        ? 'One hero can learn this for the rest of the run.' : 'Revive a hero who can learn this first.'), [
        ...learners.map(({ heroId }) => ({ id: `dungeon-learn-${heroId}`, label: `Teach ${heroId[0].toUpperCase()}${heroId.slice(1)}`,
          run: async () => { await session.dispatch({ ...dungeonBoundary(s), type: 'learnLesson', lessonId: id, heroId }); focus(); } })),
        { id: 'dungeon-learn-later', label: 'Later', run: focus },
      ], focus);
    }, false, `dungeon-${id.replace(':', '-')}`);
    launch.setAttribute('aria-haspopup', 'dialog');
    sidebar.append(launch);
  }
  const blessings = actions.inspectOnly ? [] : availableBlessings(s);
  if (blessings.length) {
    const focus = () => root.querySelector<HTMLElement>('h1')?.focus();
    const later = { id: 'dungeon-blessing-later', label: 'Not now', run: focus };
    const worn = new Set(s.ownership.assignments.map(({ instanceId }) => instanceId));
    const payments = [
      ...s.ownership.consumables.map(({ itemId, quantity }) => ({ payment: itemId as string, label: `${items[itemId].label} ×${quantity}` })),
      // Identical spare equipment needs only one button.
      ...s.ownership.equipment.filter(({ instanceId }) => !worn.has(instanceId) && !(s.gearRarity && isStashGear(s.id, instanceId)))
        .filter(({ itemId }, index, spare) => spare.findIndex(item => item.itemId === itemId) === index)
        .map(({ itemId, instanceId }) => ({ payment: instanceId, label: items[itemId].label })),
    ];
    const pay = ({ id, label, effect }: BlessingDef) => dialogs.showChoices(`Trade for ${label}?`, `${effect} Choose one item to give up.`, [
      ...payments.map((item, index) => ({ id: `dungeon-blessing-pay-${index}`, label: `Trade ${item.label}`, run: async () => {
        await session.dispatch({ ...dungeonBoundary(s), type: 'takeBlessing', blessingId: id, payment: item.payment }); focus();
      } })), later,
    ], focus);
    const launch = button('Take a blessing', () => {
      const list = el('dl');
      for (const { label, effect } of blessings) list.append(el('dt', label), el('dd', effect));
      const message = el('div');
      message.append(el('p', payments.length ? 'The guardian is beaten. Trade one item for one blessing.'
        : 'The guardian is beaten. You need a consumable, or equipment nobody is wearing, to trade for a blessing.'), list);
      dialogs.showChoices('Guardian’s blessing', message, [
        ...(payments.length ? blessings.map(blessing => ({ id: blessing.id.replace(':', '-'), label: blessing.label, keepOpen: true, run: () => pay(blessing) })) : []),
        later,
      ], focus);
    }, false, 'dungeon-blessing');
    launch.setAttribute('aria-haspopup', 'dialog');
    sidebar.append(launch);
  }
  // Dungeons begun before the stash existed cannot use it.
  const stash = s.gearRarity ? (actions.stash ?? []).filter(piece => !s.ownership.equipment.some(({ instanceId }) => instanceId === piece.instanceId)) : [];
  const gearText = (def: ItemDef, rarity?: GearRarity) =>
    `${rarity ? `${GEAR_RARITY_LABELS[rarity]} · ` : ''}${def.kind === 'equipment' ? `${EQUIPMENT_SLOTS[def.slot]} · ` : ''}${itemEffectText(def)}`;
  const canReturn = s.gearRarity && s.ownership.equipment.some(item => isStashGear(s.id, item.instanceId));
  const freeSpace = canReturn ? 'Return stashed gear or discard an item to make room.' : 'Discard an item to make room.';
  const emptyInventory = !s.ownership.consumables.length && !s.ownership.equipment.length && !stash.length;
  // Empty inventory has no commands bound to a revision. Keep its disclosure and focus.
  const reuseInventory = emptyInventory && previousInventory?.dataset.empty === 'true';
  const inventory = reuseInventory ? previousInventory : disclosure('dungeon-inventory','Owned items');
  if(s.offer){const rewards=el('section');rewards.className='dungeon-rewards slab';rewards.setAttribute('aria-label','Rewards');
    const heading=el('h2','Saved reward choice');heading.className='routed';rewards.append(heading);
    const nextStep = remaining === 0 ? 'unlock descent' : 'prepare the next encounter';
    for (const option of s.offer.options) {
      const def = items[option.itemId];
      const command: DungeonItemCommand = { ...dungeonBoundary(s), type: 'claimReward', offerId: s.offer.id, itemId: def.id };
      const claim = button(`Claim ${def.label}`, () => review(`Claim ${def.label} and ${nextStep}?`, command), actions.inspectOnly);
      const offer = el('div');
      offer.className = 'reward-option';
      const description = el('p', gearText(def));
      description.id = `reward-effect-${def.id}`;
      claim.setAttribute('aria-describedby', description.id);
      offer.append(claim, description);
      rewards.append(offer);
    }
    const decline:DungeonItemCommand={...dungeonBoundary(s),type:'declineReward',offerId:s.offer.id};
    rewards.append(button('Decline reward',()=>review('Continue without claiming either reward?',decline),actions.inspectOnly));
    if (feats) {
      const launch=button('Choose feats',()=>openFeats('dungeon-feat-reward'),false,'dungeon-feat-reward');
      launch.setAttribute('aria-haspopup','dialog');
      rewards.append(launch);
    }
    if (s.ownership.equipment.length === ITEM_BOUNDS.equipmentInstances.max &&
        s.offer.options.some(option => items[option.itemId].kind === 'equipment')) {
      const manage = button('Manage owned items', () => {
        inventory.open = true;
        inventory.querySelector('summary')?.focus();
      });
      manage.setAttribute('aria-controls', inventory.id);
      const capacity = el('p', 'Equipment inventory is full. ' + freeSpace);
      capacity.className = 'notice';
      rewards.append(capacity, manage);
    }
    header.append(rewards);
  }
  if (!reuseInventory) {
    inventory.append(el('p',`Equipment ${s.ownership.equipment.length}/${ITEM_BOUNDS.equipmentInstances.max} · ${freeSpace}`));
    if(!s.ownership.consumables.length&&!s.ownership.equipment.length)inventory.append(el('p','No owned items yet.'));
    for(const entry of [...s.ownership.consumables,...s.ownership.equipment]){
      const def=items[entry.itemId],row=el('div'),select=el('select');row.className='dungeon-item hollow';select.setAttribute('aria-label',`${def.label} target`);
      const itemKey = 'quantity' in entry ? entry.itemId : entry.instanceId;
      for(const h of s.party){
        const preview=preparationItemTarget(def,h,s.party);
        const o=el('option',preview.ok?h.heroId:`${h.heroId} (${preview.reason})`);
        o.value=h.heroId;o.disabled=!preview.ok;select.append(o);
      }
      select.id = `dungeon-target-${itemKey}`;
      const enabledOptions = [...select.options].filter(option => !option.disabled);
      select.value = (enabledOptions.find(option => option.value === itemTargets.get(select.id)) ?? enabledOptions[0])?.value ?? '';
      row.append(el('p',`${def.label}${'quantity'in entry?` ×${entry.quantity}`:''}`));
      const assignment = 'instanceId' in entry
        ? s.ownership.assignments.find(a => a.instanceId === entry.instanceId) : undefined;
      row.append(el('p', gearText(def, 'rarity' in entry ? entry.rarity : undefined)));
      if (assignment) {
        const owner = assignment.heroId;
        row.append(el('strong', 'Equipped by ' + owner[0].toUpperCase() + owner.slice(1)));
      } else row.append(select);
      if('quantity'in entry){
        row.append(button(`Use ${def.label}`,()=>{
          const hero=s.party.find(h=>h.heroId===select.value);
          if(!hero)return;
          const preview=preparationItemTarget(def,hero,s.party);
          const result=preview.ok?`${hero.heroId} will have ${preview.hp}/${hero.maxHp} HP.`:`${hero.heroId} cannot use this item (${preview.reason}).`;
          review(`Use ${def.label} on ${hero.heroId}? ${result}`,
            {...dungeonBoundary(s),type:'useItem',itemId:def.id,heroId:hero.heroId});
        },actions.inspectOnly||!select.value||!['ready','reward'].includes(s.phase),`dungeon-use-${itemKey}`));
      }
      else if (def.kind === 'equipment') {
        const instanceId = entry.instanceId;
        row.dataset.instanceId = instanceId;
        const replaced = () => {
          const worn = !assignment && s.ownership.assignments.find(a => a.heroId === select.value && a.slot === def.slot);
          return worn && s.ownership.equipment.find(item => item.instanceId === worn.instanceId);
        };
        const comparison = el('p');
        if (!assignment) {
          const compare = () => {
            const old = replaced();
            comparison.textContent = old ? `Replaces ${items[old.itemId].label} · ${itemEffectText(items[old.itemId])}` : '';
            comparison.hidden = !old;
          };
          select.onchange = compare;
          compare();
          row.append(comparison);
        }
        const action = assignment ? 'Unequip' : 'Equip';
        row.append(button(`${action} ${def.label}`, () => {
          const old = replaced();
          review(`${action} ${def.label}?` + (old ? ` It replaces ${items[old.itemId].label}.` : ''),
            { ...dungeonBoundary(s), type: assignment ? 'unequipItem' : 'equipItem', instanceId,
              heroId: assignment?.heroId ?? select.value as HeroId, slot: def.slot });
        }, actions.inspectOnly || (!assignment && !select.value) || !['ready','reward'].includes(s.phase), `dungeon-equip-${itemKey}`));
      }
      if('instanceId'in entry){
        const command:DungeonItemCommand={...dungeonBoundary(s),type:'discardEquipment',instanceId:entry.instanceId};
        const focus=()=>root.querySelector<HTMLElement>('h1')?.focus();
        if(s.gearRarity&&isStashGear(s.id,entry.instanceId))row.append(button(`Return ${def.label} to stash`,
          ()=>review(`Return ${def.label} to your stash${assignment?` and unequip it from ${assignment.heroId}`:''}? You can take it again.`,command),
          actions.inspectOnly||!['ready','reward'].includes(s.phase),`dungeon-return-${itemKey}`));
        else row.append(button(`Discard ${def.label}`,()=>dialogs.showChoices('Discard equipment?',`Permanently discard ${def.label}${assignment?` and unequip it from ${assignment.heroId}`:''}? No item or currency is received.`,[
          {id:'dungeon-discard-cancel',label:'Cancel',run:focus},
          {id:'dungeon-discard-confirm',label:'Discard',harm:true,run:async()=>{await session.dispatch(command);focus();}},
        ],focus),actions.inspectOnly||!['ready','reward'].includes(s.phase),`dungeon-discard-${itemKey}`,true));
      }
      inventory.append(row);
    }
    if (stash.length) {
      const full = s.ownership.equipment.length >= ITEM_BOUNDS.equipmentInstances.max;
      inventory.append(el('h3', 'Stash'), el('p', full ? 'You already hold six pieces of equipment. Return or discard one to take another.'
        : 'Rare or better gear kept from earlier dungeons. It stays yours however this dungeon ends.'));
      for (const piece of stash) {
        const def = items[piece.itemId], row = el('div');
        row.className = 'dungeon-item hollow';
        row.dataset.stashId = piece.instanceId;
        row.append(el('p', def.label), el('p', gearText(def, piece.rarity)), button(`Take ${def.label} from stash`,
          async () => { await session.dispatch({ ...dungeonBoundary(s), type: 'takeFromStash', gear: piece }); root.querySelector<HTMLElement>('h1')?.focus(); },
          actions.inspectOnly || full || s.phase !== 'ready', `dungeon-take-${piece.instanceId}`));
        inventory.append(row);
      }
    }
    inventory.dataset.empty = String(emptyInventory);
    if (previousInventory) previousInventory.replaceWith(inventory);
    else after.prepend(inventory);
  }
  if (!after.querySelector('#dungeon-travel')) {
    if (actions.materials) {
      const launcher = button('Materials', actions.materials, false, 'dungeon-materials');
      launcher.setAttribute('aria-haspopup', 'dialog');
      after.append(launcher);
    }
    const travel=disclosure('dungeon-travel','Travel and map guide');
    if(tutorial)travel.append(el('p','Practice is saved separately. Reopen Dungeon tutorial to resume. It never counts in the Hall of Records.'));
    travel.append(
      el('p','Use the direction buttons around the map, tap an adjacent cell, or press the arrow keys or WASD (when enabled) to move. Scroll within the map to inspect the floor; the view follows your next step. ' + (tutorial ? 'Practice markers stay put.' : 'Enemies move when you move.')),
      el('p','● Player · N Normal · E Elite · V Vault · G Guardian · ◆ loot · ✓ cleared · ↑ upstairs · ↓ downstairs. Raised edges mark walls. Hatching marks remembered terrain.'),
      el('p',tutorial
        ? 'Step toward N and confirm to start combat. Scouts cleared one marker, so defeating N and then G unlocks the stairs. Loot is optional.'
        : 'Step toward an uncleared encounter and confirm to start combat from your current tile. Clear all three encounters to unlock descent. Loot can be left behind without blocking travel.'),
      el('p','Stepping onto loot collects what fits. Remaining items stay on the ground. Freeing inventory space while standing on a pile retries pickup without moving enemies. Loot does not equip gear or use healing items.'),
      el('p','Move onto an available stair to travel automatically. On arrival or after continuing a save, step off and back onto the stair to travel again. Upstairs is unavailable on floor 1.'),
    );
    after.append(travel);
    if(actions.recover)after.append(button('Save recovery',actions.recover,false,'dungeon-recovery'));
    if(actions.restart)after.append(button(tutorial ? 'Restart tutorial' : 'Start new dungeon',actions.restart,false,'dungeon-restart'));
    if(actions.end)after.append(button('End Run',actions.end,false,'dungeon-end-run',true));
    if (!actions.inspectOnly) {
      const nav = el('nav');
      for (const [mode, label] of [['run', 'Three-battle scenario'], ['battle', 'Single battle'], ['map', 'Map prototype']] as const) {
        const link = el('a', label);
        link.href = otherModeHref(mode, import.meta.env.BASE_URL);
        link.id = `dungeon-link-${mode}`;
        nav.append(link);
      }
      after.append(nav);
    }
  }
  mapView.fitPendingViewport();
  if (active && focusId && (document.activeElement !== active || active.matches(':disabled'))) {
    const target = root.querySelector<HTMLElement>(`#${CSS.escape(focusId)}`);
    const focusTarget = target && !target.matches(':disabled') ? target : root.querySelector<HTMLElement>('#dungeon-map');
    focusTarget?.focus({preventScroll:true});
  }
}
