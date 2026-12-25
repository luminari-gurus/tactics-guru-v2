export const ROUTINE_CUTSCENES_KEY = 'tactics-guru:routine-cutscenes';
let unsavedPreference: boolean | undefined;

export function routineCutscenesEnabled(): boolean {
  if (unsavedPreference !== undefined) return unsavedPreference;
  try {
    const tabPreference = sessionStorage.getItem(ROUTINE_CUTSCENES_KEY);
    if (tabPreference === 'on' || tabPreference === 'off') return tabPreference === 'on';
  } catch { /* The persisted device preference may still be available. */ }
  try {
    return localStorage.getItem(ROUTINE_CUTSCENES_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function mountCutscenePreference(parent: HTMLElement): void {
  const field = document.createElement('fieldset');
  const legend = document.createElement('legend');
  legend.textContent = 'Cutscenes';
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = routineCutscenesEnabled();
  const help = document.createElement('p');
  help.id = 'routine-cutscenes-help';
  help.textContent = 'Turn off to skip routine cutscenes, including dungeon battle victory and defeat. Designated story or progression cutscenes may still play. You can skip any cutscene.';
  input.setAttribute('aria-describedby', help.id);
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  input.addEventListener('change', () => {
    const value = input.checked ? 'on' : 'off';
    try {
      localStorage.setItem(ROUTINE_CUTSCENES_KEY, value);
    } catch {
      try {
        sessionStorage.setItem(ROUTINE_CUTSCENES_KEY, value);
        unsavedPreference = undefined;
        status.textContent = 'Your cutscene preference applies in this tab.';
      } catch {
        unsavedPreference = input.checked;
        status.textContent = 'This browser could not save your preference. The choice applies until you leave the page.';
      }
      return;
    }
    unsavedPreference = undefined;
    try { sessionStorage.removeItem(ROUTINE_CUTSCENES_KEY); }
    catch { /* Access to tab storage is optional. */ }
    status.textContent = '';
  });
  label.append(input, ' Play routine cutscenes');
  field.append(legend, label, help, status);
  parent.append(field);
}
