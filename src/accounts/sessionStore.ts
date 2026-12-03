export class SessionStoreUnavailable extends Error {}

const storeName = 'sessions';
let database: Promise<IDBDatabase> | undefined;

function openStore(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('tactics-guru:accounts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      db.onclose = () => { database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new SessionStoreUnavailable());
  }).catch(error => {
    database = undefined;
    throw error;
  });
  return database;
}

// localStorage changes can still be in transit when a Web Lock is handed to
// another tab. Use a transaction for the state that governs credential writes.
export async function changeStoredSession<T>(
  key: string,
  change: (stored: string | undefined, write: (value: string) => void) => T,
): Promise<T> {
  const db = await openStore().catch(() => { throw new SessionStoreUnavailable(); });
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    const read = store.get(key);
    let result: T;
    read.onsuccess = () => {
      try { result = change(read.result, value => { store.put(value, key); }); }
      catch (error) {
        transaction.abort();
        reject(error);
      }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error);
  });
}
