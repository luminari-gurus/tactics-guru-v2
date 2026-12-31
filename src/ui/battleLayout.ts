/** Shared responsive shell for standalone battles and authored run encounters. */
export function mountBattleLayout(): void {
  document.body.classList.add('battle-mode');
  document.querySelector<HTMLElement>('#battlefield')!.hidden = false;
  document.querySelector<HTMLElement>('#fit-restart')!.hidden = false;
  document.querySelector<HTMLElement>('#board-caption')!.hidden = false;
  const panel = document.querySelector<HTMLElement>('#fit-panel')!;
  const scroll = document.createElement('div');
  scroll.id = 'battle-scroll'; scroll.tabIndex = 0;
  scroll.setAttribute('aria-label', 'Actions, target and secondary tools; scroll for more');
  scroll.append(...panel.childNodes);
  scroll.prepend(scroll.querySelector('#battle-controls')!);
  const dock = document.createElement('div');
  dock.id = 'battle-dock';
  dock.append(scroll);
  const actor = document.createElement('header');
  actor.id = 'battle-actor'; actor.tabIndex = 0;
  actor.setAttribute('aria-label', 'Acting unit information; scroll for details');
  actor.hidden = true;
  // Desktop lifts this group onto the battlefield; elsewhere it lays out as part of the panel.
  const overview = document.createElement('div');
  overview.id = 'battle-overview';
  overview.append(actor);
  panel.append(overview, dock);
}
