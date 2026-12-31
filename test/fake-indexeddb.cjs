'use strict';
const assert = require('node:assert/strict');

/** Multi-store stand-in for IndexedDB v2 (`office-species-phone`). `dead` connections throw as a closed one does. */
function fakeIndexedDB() {
  const stores = new Map();
  const opened = [];
  const later = (request, result) => queueMicrotask(() => { request.result = result; request.onsuccess?.(); });
  return {
    opened,
    stores,
    open(name, version) {
      const db = {
        name,
        version,
        dead: false,
        objectStoreNames: { contains: (n) => stores.has(n) },
        createObjectStore(n) { if (!stores.has(n)) stores.set(n, new Map()); },
        close() { this.dead = true; },
        transaction(names, _mode) {
          if (this.dead) throw Object.assign(new Error('closing'), { name: 'InvalidStateError' });
          const list = Array.isArray(names) ? names : [names];
          const transaction = {};
          let scheduled = false;
          const finish = () => {
            if (scheduled) return;
            scheduled = true;
            setImmediate(() => transaction.oncomplete?.());
          };
          transaction.objectStore = (storeName) => {
            assert.ok(list.includes(storeName), `store ${storeName} not in transaction`);
            const map = stores.get(storeName);
            assert.ok(map, `missing objectStore ${storeName}`);
            return {
              get(key) { const r = {}; later(r, map.get(key)); finish(); return r; },
              put(v, key) { map.set(key, v); finish(); const r = {}; later(r, key); return r; },
              delete(key) { map.delete(key); finish(); const r = {}; later(r, undefined); return r; }
            };
          };
          return transaction;
        }
      };
      opened.push(db);
      const request = { result: db };
      queueMicrotask(() => {
        request.onupgradeneeded?.({ target: request });
        request.onsuccess?.();
      });
      return request;
    }
  };
}

module.exports = fakeIndexedDB;
