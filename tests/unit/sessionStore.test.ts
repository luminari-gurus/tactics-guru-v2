import { afterEach, beforeEach, expect, test, vi } from 'vitest';

beforeEach(() => { vi.useFakeTimers(); vi.resetModules(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test('a stalled database open times out and a late connection is closed', async () => {
  const request = { result: { close: vi.fn() }, onsuccess: () => {}, onerror: () => {} };
  vi.stubGlobal('indexedDB', { open: () => request });
  const { changeStoredSession, sessionStorageTimeout } = await import('../../src/accounts/sessionStore');
  const change = vi.fn();
  const operation = changeStoredSession('test', change);
  const rejected = expect(operation).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(sessionStorageTimeout);
  await rejected;
  request.onsuccess();
  expect(request.result.close).toHaveBeenCalledOnce();
  expect(change).not.toHaveBeenCalled();
});

test('a stalled transaction is aborted and a late read does not mutate the store', async () => {
  const read = { result: 'null', onsuccess: () => {} };
  const put = vi.fn();
  const transaction = { abort: vi.fn(), objectStore: () => ({ get: () => read, put }) };
  const db = { close: vi.fn(), transaction: () => transaction };
  const request = { result: db, onsuccess: () => {} };
  vi.stubGlobal('indexedDB', { open: () => request });
  const { changeStoredSession, sessionStorageTimeout } = await import('../../src/accounts/sessionStore');
  const change = vi.fn((_stored, write) => write('new'));
  const operation = changeStoredSession('test', change);
  const rejected = expect(operation).rejects.toThrow();
  request.onsuccess();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(sessionStorageTimeout);
  await rejected;
  expect(transaction.abort).toHaveBeenCalledOnce();
  read.onsuccess();
  expect(change).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
});
