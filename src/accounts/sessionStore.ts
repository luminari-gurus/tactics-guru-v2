export class SessionStoreUnavailable extends Error {}

export const sessionStorageTimeout = 2000;
const storeName = 'sessions';
let database: Promise<IDBDatabase> | undefined;

function openStore(): Promise<IDBDatabase> {
  if (database) return database;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => fail(), sessionStorageTimeout);
    function fail(error: unknown = new SessionStoreUnavailable()) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    }
    try {
      const request = indexedDB.open('tactics-guru:accounts', 1);
      request.onupgradeneeded = () => {
        if (settled) { request.transaction?.abort(); return; }
        request.result.createObjectStore(storeName);
      };
      request.onsuccess = () => {
        const db = request.result;
        if (settled) { db.close(); return; }
        settled = true;
        clearTimeout(timer);
        const invalidate = () => {
          db.close();
          if (database === opening) database = undefined;
        };
        db.onversionchange = invalidate;
        db.onclose = invalidate;
        resolve(db);
      };
      request.onerror = () => fail(request.error);
      request.onblocked = () => fail();
    } catch (error) { fail(error); }
  });
  database = opening;
  void opening.catch(() => { if (database === opening) database = undefined; });
  return opening;
}

// IndexedDB is the only authority. A timed-out transaction is aborted; even
// if its completion event was delayed, the caller must reread before use.
export async function changeStoredSession<T>(
  key: string,
  change: (stored: string | undefined, write: (value: string) => void) => T,
): Promise<T> {
  const db = await openStore().catch(() => { throw new SessionStoreUnavailable(); });
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    let settled = false;
    const timer = setTimeout(() => fail(new SessionStoreUnavailable()), sessionStorageTimeout);
    function fail(error: unknown) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      reject(error);
    }
    transaction.onabort = () => fail(transaction.error ?? new SessionStoreUnavailable());
    let result: T;
    transaction.oncomplete = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    try {
      const store = transaction.objectStore(storeName);
      const read = store.get(key);
      read.onsuccess = () => {
        if (settled) return;
        try { result = change(read.result, value => { store.put(value, key); }); }
        catch (error) { fail(error); }
      };
    } catch (error) { fail(error); }
  });
}
