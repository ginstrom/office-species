/**
 * Versioned IndexedDB persistence (`X6`, `C-STORAGE`) for the hosted phone PWA.
 *
 * Database `office-species-phone` (schema v2) holds three object stores:
 * - `pairing` (key `'current'`): single paired desktop identity + Noise X25519 keys.
 * - `view` (key `'last'`): last `SavedView`, sanitized with `withoutActions()`.
 * - `prefs`: minimal UI preferences (`'ui'`) and open command IDs (`'open'`).
 *
 * Every mutation runs in a single IndexedDB transaction so multiple tabs cannot overwrite each other.
 */
import type { Permission, PhoneSnapshot } from '../shared/phone/protocol';
import type { SentCommand } from '../shared/phoneClient/commands';
import { withoutActions, type PhonePrefs, type PhoneStorage, type SavedPairing, type SavedView } from '../shared/phoneClient/storage';

export const DB_NAME = 'office-species-phone';
export const DB_VERSION = 2;
export const STORE_PAIRING = 'pairing';
export const STORE_VIEW = 'view';
export const STORE_PREFS = 'prefs';
export const KEY_CURRENT = 'current';
export const KEY_LAST = 'last';
export const KEY_UI = 'ui';
export const KEY_OPEN = 'open';

/** Stored shape in the `view` object store (`X6`). */
interface StoredViewRecord {
  savedAt: number;
  view: PhoneSnapshot;
  can: Permission[];
  lang: string;
}

/** Stored open command IDs (never command text) in the `prefs` object store. */
interface StoredOpenRecord {
  pairingId: string;
  open: SentCommand[];
}

const isValidPairing = (v: unknown): v is SavedPairing => {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Partial<SavedPairing>;
  return (
    r.schemaVersion === 3 &&
    typeof r.pairingId === 'string' && r.pairingId.length > 0 &&
    (r.mode === 'full' || r.mode === 'limited' || r.mode === 'view-only') &&
    Number.isInteger(r.protocolVersion) && r.protocolVersion! >= 1 && r.protocolVersion! <= 255 &&
    typeof r.relayOrigin === 'string' && r.relayOrigin.length > 0 &&
    typeof r.renewalToken === 'string' && r.renewalToken.length > 0 &&
    typeof r.name === 'string' &&
    typeof r.routeId === 'string' && r.routeId.length > 0 &&
    typeof r.desktopPublicKey === 'string' && r.desktopPublicKey.length > 0 &&
    typeof r.deviceId === 'string' && r.deviceId.length > 0 &&
    typeof r.channelId === 'string' && r.channelId.length > 0 &&
    typeof r.devicePublicKey === 'string' && r.devicePublicKey.length > 0 &&
    typeof r.deviceSecretKey === 'string' && r.deviceSecretKey.length > 0 &&
    typeof r.pairedAt === 'number'
  );
};

const done = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export function createStorage(): PhoneStorage {
  let opened: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of [STORE_PAIRING, STORE_VIEW, STORE_PREFS]) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name);
          }
        }
      };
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

  async function begin(stores: string | string[], mode: IDBTransactionMode): Promise<IDBTransaction> {
    try {
      return (await open()).transaction(stores, mode);
    } catch (error) {
      // Closed without saying so: open it once more.
      if ((error as Error).name !== 'InvalidStateError') throw error;
      opened = null;
      return (await open()).transaction(stores, mode);
    }
  }

  function finishTx<T>(tx: IDBTransaction, readResult: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(readResult());
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  /** Clear `alertsOptIn` when pairing changes or is forgotten while keeping `lang`. */
  function resetAlertsPrefOnTx(tx: IDBTransaction): void {
    const prefsStore = tx.objectStore(STORE_PREFS);
    prefsStore.delete(KEY_OPEN);
    const readUi = prefsStore.get(KEY_UI);
    readUi.onsuccess = () => {
      const prev = readUi.result as PhonePrefs | undefined;
      if (prev && typeof prev === 'object' && 'alertsOptIn' in prev) {
        const { alertsOptIn: _, ...rest } = prev;
        prefsStore.put(rest, KEY_UI);
      }
    };
  }

  return {
    async load() {
      const tx = await begin([STORE_PAIRING, STORE_VIEW, STORE_PREFS], 'readonly');
      const [rawPairing, rawView, rawOpen] = await Promise.all([
        done(tx.objectStore(STORE_PAIRING).get(KEY_CURRENT)),
        done(tx.objectStore(STORE_VIEW).get(KEY_LAST)),
        done(tx.objectStore(STORE_PREFS).get(KEY_OPEN))
      ]);
      if (!isValidPairing(rawPairing)) return null;
      const viewRec = rawView as StoredViewRecord | undefined;
      const view: SavedView | undefined = viewRec && typeof viewRec.savedAt === 'number' && viewRec.view
        ? {
            snapshot: withoutActions(viewRec.view),
            can: Array.isArray(viewRec.can) ? viewRec.can : [],
            lang: typeof viewRec.lang === 'string' ? viewRec.lang : viewRec.view.office?.lang ?? 'en',
            at: viewRec.savedAt
          }
        : undefined;
      const openRec = rawOpen as StoredOpenRecord | undefined;
      const open = openRec && openRec.pairingId === rawPairing.pairingId && Array.isArray(openRec.open)
        ? openRec.open
        : undefined;
      return {
        pairing: rawPairing,
        ...(view ? { view } : {}),
        ...(open ? { open } : {})
      };
    },

    async save(pairing) {
      const tx = await begin([STORE_PAIRING, STORE_VIEW, STORE_PREFS], 'readwrite');
      tx.objectStore(STORE_PAIRING).put(pairing, KEY_CURRENT);
      tx.objectStore(STORE_VIEW).delete(KEY_LAST);
      resetAlertsPrefOnTx(tx);
      await finishTx(tx, () => undefined);
    },

    async keep(pairingId, view) {
      const tx = await begin([STORE_PAIRING, STORE_VIEW], 'readwrite');
      const read = tx.objectStore(STORE_PAIRING).get(KEY_CURRENT);
      read.onsuccess = () => {
        const current = read.result;
        if (isValidPairing(current) && current.pairingId === pairingId) {
          const record: StoredViewRecord = {
            savedAt: view.at,
            view: withoutActions(view.snapshot),
            can: [...view.can],
            lang: view.lang
          };
          tx.objectStore(STORE_VIEW).put(record, KEY_LAST);
        }
      };
      await finishTx(tx, () => undefined);
    },

    async spendTicket(pairingId) {
      const tx = await begin(STORE_PAIRING, 'readwrite');
      const store = tx.objectStore(STORE_PAIRING);
      const read = store.get(KEY_CURRENT);
      read.onsuccess = () => {
        const current = read.result;
        if (isValidPairing(current) && current.pairingId === pairingId) {
          const { channelTicket: _, channelTicketExpiresAt: __, ...rest } = current;
          store.put(rest, KEY_CURRENT);
        }
      };
      await finishTx(tx, () => undefined);
    },

    async keepOpen(pairingId, open) {
      const tx = await begin([STORE_PAIRING, STORE_PREFS], 'readwrite');
      const read = tx.objectStore(STORE_PAIRING).get(KEY_CURRENT);
      read.onsuccess = () => {
        const current = read.result;
        if (isValidPairing(current) && current.pairingId === pairingId) {
          const record: StoredOpenRecord = { pairingId, open: [...open] };
          tx.objectStore(STORE_PREFS).put(record, KEY_OPEN);
        }
      };
      await finishTx(tx, () => undefined);
    },

    async forget(pairingId) {
      const tx = await begin([STORE_PAIRING, STORE_VIEW, STORE_PREFS], 'readwrite');
      let deleted = false;
      const read = tx.objectStore(STORE_PAIRING).get(KEY_CURRENT);
      read.onsuccess = () => {
        const current = read.result;
        if (pairingId !== undefined && isValidPairing(current) && current.pairingId !== pairingId) {
          deleted = false;
          return;
        }
        tx.objectStore(STORE_PAIRING).delete(KEY_CURRENT);
        tx.objectStore(STORE_VIEW).delete(KEY_LAST);
        resetAlertsPrefOnTx(tx);
        deleted = true;
      };
      return finishTx(tx, () => deleted);
    },

    async loadPrefs() {
      const tx = await begin(STORE_PREFS, 'readonly');
      const raw = (await done(tx.objectStore(STORE_PREFS).get(KEY_UI))) as PhonePrefs | undefined;
      return raw && typeof raw === 'object' ? raw : {};
    },

    async savePrefs(prefs) {
      const tx = await begin(STORE_PREFS, 'readwrite');
      const store = tx.objectStore(STORE_PREFS);
      const read = store.get(KEY_UI);
      read.onsuccess = () => {
        const prev = (read.result as PhonePrefs | undefined) ?? {};
        store.put({ ...prev, ...prefs }, KEY_UI);
      };
      await finishTx(tx, () => undefined);
    }
  };
}
