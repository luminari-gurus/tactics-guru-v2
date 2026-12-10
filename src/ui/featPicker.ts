import type { BattleDialogs } from './dialogs';
import { createFeatPickerState, type FeatPickerOffer, type FeatPickerPort } from './featPickerState';
import './featPicker.css';

const radioName = 'feat-picker-draft';
const confirmId = 'feat-picker-confirm', deferId = 'feat-picker-defer', checkId = 'feat-picker-check';

export function featPickerFocusCycle<T extends { readonly tagName: string; readonly getAttribute: (name: string) => string | null;
  readonly checked?: boolean }>(controls: readonly T[]): readonly T[] {
  const radio = (element: T) => element.tagName === 'INPUT' && element.getAttribute('name') === radioName;
  const options = controls.filter(radio);
  const tabStop = options.find(option => option.checked) ?? options[0];
  return controls.filter(option => !radio(option) || option === tabStop);
}

export function featPickerArrowTarget(index: number, count: number, key: string): number | null {
  if (index < 0 || index >= count) return null;
  const direction = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : key === 'ArrowRight' || key === 'ArrowDown' ? 1 : 0;
  return direction ? (index + direction + count) % count : null;
}

const details = (tag: 'p' | 'h3' | 'h4' | 'span', text: string) => {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
};

/** Shared modal, not a route or an admission source. Opens only when invoked. */
export function openFeatPicker(dialogs: Pick<BattleDialogs, 'showChoices' | 'dismiss' | 'element'>, initial: FeatPickerOffer | null,
  port: FeatPickerPort, returnFocus: () => HTMLElement | null) {
  const root = document.createElement('section');
  root.className = 'feat-picker';
  const content = document.createElement('div');
  const status = details('p', '');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-atomic', 'true');
  const permanence = details('p', 'Confirmed choices are permanent for this run.');
  root.append(content, permanence, status);
  let currentOffer: FeatPickerOffer | null | undefined;
  let radios: { id: string; input: HTMLInputElement }[] = [];
  const button = (id: string) => dialogs.element.querySelector<HTMLButtonElement>('#' + id)!;
  const state = createFeatPickerState(initial,port,next=>{
    if (!dialogs.element.contains(root)) return;
    const focused = document.activeElement;
    const hadRadioFocus = radios.some(({ input }) => input === focused);
    if (currentOffer !== next.offer) {
      currentOffer = next.offer;
      radios = [];
      content.replaceChildren();
      if (next.offer) {
        const { heroLabel, tier, remaining, cards } = next.offer;
        content.append(details('h3', `${heroLabel} · Tier ${tier} · ${remaining} pending ${remaining === 1 ? 'pick' : 'picks'}`));
        const choices = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = 'Select one option to preview';
        choices.append(legend);
        const groups = [
          { label:'New at this tier', cards: cards.filter(card=>card.tier===tier) },
          { label:'Earlier eligible choices', cards: cards.filter(card=>card.tier<tier) },
        ];
        for (const group of groups) {
          if (!group.cards.length) continue;
          choices.append(details('h4',group.label));
          for (const card of group.cards) {
            const label = document.createElement('label');
            label.className = 'feat-picker-card';
            const input = document.createElement('input');
            input.type = 'radio'; input.name = radioName; input.value = card.id;
            input.addEventListener('change', () => { if (input.checked) state.pick(card.id); });
            input.addEventListener('keydown', event => {
              const position = radios.findIndex(entry => entry.input === input);
              const target = featPickerArrowTarget(position,radios.length,event.key);
              if (target === null) return;
              event.preventDefault();
              radios[target].input.focus();
              state.pick(radios[target].id);
            });
            const title = details('span', `${card.label} · Tier ${card.tier} · ${card.kind}`);
            title.id = `feat-picker-option-${radios.length}`;
            const description = [card.effect, card.timing, card.targeting, card.limits].filter(text => text !== undefined)
              .map((text,index) => {
                const line=details('span',text);
                line.id=`${title.id}-detail-${index}`;
                return line;
              });
            input.setAttribute('aria-labelledby', title.id);
            input.setAttribute('aria-describedby', description.map(line=>line.id).join(' '));
            label.append(input, title, ...description);
            choices.append(label);
            radios.push({id:card.id,input});
          }
        }
        content.append(choices);
      }
    }
    const busy = next.phase === 'saving' || next.phase === 'checking', unverified = next.phase === 'unverified';
    for (const { id,input } of radios) {
      input.checked = id === next.draft;
      // Preserve the focused radio while saving/refreshing; stage new drafts only when ready.
      input.disabled = next.phase !== 'ready';
    }
    const selected = next.offer?.cards.find(card=>card.id===next.draft);
    const confirm = button(confirmId), defer = button(deferId), check = button(checkId);
    confirm.textContent = selected ? `Confirm ${selected.label}` : 'Confirm';
    confirm.disabled = !selected || next.phase !== 'ready';
    defer.textContent = next.offer ? 'Not now' : 'Done';
    defer.disabled = busy;
    check.hidden = !unverified;
    if (status.textContent !== next.message) status.textContent = next.message;
    if (busy && (focused === confirm || focused === check || hadRadioFocus)) {
      status.tabIndex = -1;
      status.focus();
    } else if (unverified && focused === status) check.focus();
    else if (next.phase === 'ready' && (hadRadioFocus || focused === status)) {
      (radios.find(({id})=>id===next.draft)?.input ?? radios[0]?.input ?? defer).focus();
    }
  });
  // The renderer is first called after the modal mounts its controls.
  dialogs.showChoices('Choose a feat', root, [
    { id: confirmId, label: 'Confirm', keepOpen: true, run: () => { void state.confirm(); } },
    { id: checkId, label: 'Check save', keepOpen: true, run: () => { void state.check(); } },
    { id: deferId, label: 'Not now', keepOpen: true, run: () => dialogs.dismiss() },
  ], () => state.close(), { focusTitle: true, returnFocus, canCancel: () => state.canDismiss(), focusCycle: featPickerFocusCycle });
  state.redraw();
}
