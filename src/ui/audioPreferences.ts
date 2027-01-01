type Channel = 'sfx' | 'music';
const pageChoice: Partial<Record<Channel, boolean>> = {};

/** Each channel is on until the player turns it off, independent of saved games and of the other. */
export function audioEnabled(channel: Channel): boolean {
  if (pageChoice[channel] !== undefined) return pageChoice[channel];
  const key = 'tactics-guru:audio:' + channel;
  try {
    const value = sessionStorage.getItem(key);
    if (value === 'on' || value === 'off') return value === 'on';
  } catch { /* The device preference may still be available. */ }
  try { return localStorage.getItem(key) !== 'off'; }
  catch { return true; }
}

export function setAudioEnabled(channel: Channel, enabled: boolean): string {
  const key = 'tactics-guru:audio:' + channel;
  const value = enabled ? 'on' : 'off';
  delete pageChoice[channel];
  try {
    localStorage.setItem(key, value);
    try { sessionStorage.removeItem(key); } catch { /* Optional tab storage. */ }
    return '';
  } catch {
    try {
      sessionStorage.setItem(key, value);
      return 'Saved in this tab only.';
    } catch {
      pageChoice[channel] = enabled;
      return 'Could not save. This choice applies only on this page.';
    }
  }
}

export function mountAudioPreferences(parent: HTMLElement, onMusicChange: () => void) {
  const field = document.createElement('fieldset');
  field.dataset.audioPreferences = '';
  const legend = document.createElement('legend');
  legend.textContent = 'Sound controls';
  field.append(legend);
  for (const channel of ['sfx', 'music'] as const) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = audioEnabled(channel);
    const label = document.createElement('label');
    label.append(input, channel === 'sfx' ? 'Battle sound effects' : 'Music');
    const status = document.createElement('div');
    status.setAttribute('role', 'status');
    input.addEventListener('change', () => {
      status.textContent = setAudioEnabled(channel, input.checked);
      if (channel === 'music') onMusicChange();
    });
    field.append(label, status);
  }
  const help = document.createElement('p');
  help.textContent = 'Choose Play music on the title screen. In the dungeon or a battle, interact with the board to start music.';
  field.append(help);
  parent.append(field);
}
