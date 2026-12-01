import type { RankedDungeonCapture } from '../persistence/rankedDungeonCapture';
import { rankedFinishMessage } from '../persistence/rankedFinishOutbox';

export function watchRankedFinishes(capture: RankedDungeonCapture, render: () => void, signal?: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  const options = { signal };
  const wake = async () => {
    if (signal?.aborted) return;
    render();
    if (running) return;
    clearTimeout(timer);
    running = true;
    try { await capture.flushFinishes(); }
    finally { running = false; }
    if (signal?.aborted) return;
    render();
    if (!document.hidden && capture.canUpload && capture.finishStatuses().some(({ finish }) => finish.status === 'pending')) {
      timer = setTimeout(wake, 5000);
    }
  };
  window.addEventListener('online', wake, options);
  window.addEventListener('focus', wake, options);
  window.addEventListener('storage', event => { if (event.key?.includes(':ranked:v1:')) void wake(); }, options);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void wake(); }, options);
  signal?.addEventListener('abort', () => clearTimeout(timer), { once: true });
  void wake();
  return wake;
}

export function showRankedFinishReceipts(area: HTMLElement, capture: RankedDungeonCapture) {
  const statuses = capture.finishStatuses();
  const text = statuses.map(({ finish }) => `${new Date(finish.at).toLocaleString()} · ${rankedFinishMessage(finish)}`).join('\n');
  area.hidden = !text;
  if (area.textContent !== text) area.textContent = text;
}
