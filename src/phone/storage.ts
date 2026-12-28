/**
 * The phone's key and last view, in IndexedDB. Each call is one transaction, so
 * two tabs can't undo each other. Safari may refuse it in a private window:
 * every call then fails, and the app says so.
 */
import type { PhoneStorage, SavedPhone } from './connection';

const STORE = 'phone';
const KEY = 'saved';

const done = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export function createStorage(): PhoneStorage {
  let opened: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('office-species', 1);
      request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
      request.onsuccess = () => {
        const db = request.result;
        // The browser may close it under us, and a newer app may want it closed.
        db.onclose = () => { opened = null; };
        db.onversionchange = () => { db.close(); opened = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    });
    opened.catch(() => { opened = null; });
    return opened;
  };

  async function begin(mode: IDBTransactionMode): Promise<IDBTransaction> {
    try {
      return (await open()).transaction(STORE, mode);
    } catch (error) {
      // Closed without saying so: open it once more.
      if ((error as Error).name !== 'InvalidStateError') throw error;
      opened = null;
      return (await open()).transaction(STORE, mode);
    }
  }

  /** `change` sees what is saved and writes, all inside one transaction. */
  async function transact<T>(change: (saved: SavedPhone | null, store: IDBObjectStore) => T): Promise<T> {
    const transaction = await begin('readwrite');
    const store = transaction.objectStore(STORE);
    let result: T;
    const read = store.get(KEY);
    read.onsuccess = () => { result = change((read.result as SavedPhone | undefined) ?? null, store); };
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  return {
    async load() {
      const store = (await begin('readonly')).objectStore(STORE);
      return ((await done(store.get(KEY))) as SavedPhone | undefined) ?? null;
    },
    save: (phone) => transact((_, store) => { store.put(phone, KEY); }),
    keep: (device, view) => transact((saved, store) => {
      if (saved?.device === device) store.put({ ...saved, view }, KEY);
    }),
    keepOpen: (device, commands) => transact((saved, store) => {
      if (saved?.device === device) store.put({ ...saved, open: commands }, KEY);
    }),
    forget: (device) => transact((saved, store) => {
      if (device !== undefined && saved && saved.device !== device) return false;
      store.delete(KEY);
      return true;
    })
  };
}
