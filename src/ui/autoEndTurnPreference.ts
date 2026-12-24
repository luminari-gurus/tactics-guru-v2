export const AUTO_END_TURN_KEY = 'tactics-guru:auto-end-turn';
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;
let unsavedPreference: boolean | undefined;

/** Off by default: Wait / End turn stays the only way to end a turn unless the player opts in. */
export function readAutoEndTurnPreference(storage?: PreferenceStorage): boolean {
  if (storage === undefined && unsavedPreference !== undefined) return unsavedPreference;
  try {
    return (storage ?? globalThis.localStorage)?.getItem(AUTO_END_TURN_KEY) === 'on';
  } catch {
    return false;
  }
}

export function writeAutoEndTurnPreference(enabled: boolean, storage?: PreferenceStorage): boolean {
  let saved = false;
  try {
    const destination = storage ?? globalThis.localStorage;
    if (destination) {
      destination.setItem(AUTO_END_TURN_KEY, enabled ? 'on' : 'off');
      saved = true;
    }
  } catch { /* Keep the preference for this visit when browser storage is unavailable. */ }
  if (storage === undefined) unsavedPreference = saved ? undefined : enabled;
  return saved;
}

export function mountAutoEndTurnPreference(parent: HTMLElement): void {
  if (parent.querySelector('[data-auto-end-turn]')) return;
  const field = document.createElement('fieldset');
  field.dataset.autoEndTurn = '';
  const legend = document.createElement('legend');
  legend.textContent = 'Ending turns';
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = readAutoEndTurnPreference();
  const help = document.createElement('p');
  help.id = 'auto-end-turn-help';
  help.textContent = "End a hero's turn once no movement or action is left. The turn still waits for you if ending it on hazardous terrain would hurt the hero.";
  input.setAttribute('aria-describedby', help.id);
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  input.addEventListener('change', () => {
    status.textContent = writeAutoEndTurnPreference(input.checked)
      ? ''
      : 'This browser could not save your preference. The choice applies until you leave the page.';
  });
  label.append(input, ' End turns automatically');
  field.append(legend, label, help, status);
  parent.append(field);
}
