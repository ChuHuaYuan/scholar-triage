/**
 * Extension-origin IndexedDB cache (DB_VERSION = 2):
 * - Store 1: `translations` (Edge local title translation cache, 30d TTL, 4 MiB soft budget).
 * - Store 2: `crossref_cache` (Crossref truncated-venue cache: positive 30d TTL, negative 7d TTL, 4 MiB budget).
 * - Uniformly handles tx.oncomplete / tx.onerror / tx.onabort + db.onclose / onversionchange.
 */

const DB_NAME = 'scholar_triage_cache_v1';
const DB_VERSION = 2;
const STORE_TRANSLATIONS = 'translations';
const STORE_CROSSREF = 'crossref_cache';

const MAX_STORE_BYTES = 4 * 1024 * 1024;
const TRANSLATION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CROSSREF_POS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CROSSREF_NEG_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_TRANSLATIONS)) {
        const s1 = db.createObjectStore(STORE_TRANSLATIONS, { keyPath: 'key' });
        s1.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CROSSREF)) {
        const s2 = db.createObjectStore(STORE_CROSSREF, { keyPath: 'key' });
        s2.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('IndexedDB open error'));
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('IndexedDB open blocked'));
    };
  });
  return dbPromise;
}

export async function getCachedTranslations(keys) {
  if (!Array.isArray(keys) || keys.length === 0) return {};
  const db = await openDb();
  const now = Date.now();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRANSLATIONS, 'readonly');
    const store = tx.objectStore(STORE_TRANSLATIONS);
    const out = {};

    for (const key of keys) {
      if (typeof key !== 'string') continue;
      const req = store.get(key);
      req.onsuccess = () => {
        const rec = req.result;
        if (rec && now - rec.updatedAt < TRANSLATION_TTL_MS && typeof rec.zh === 'string') {
          out[key] = rec.zh;
        }
      };
    }

    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error || new Error('IDB read transaction error'));
    tx.onabort = () => reject(tx.error || new Error('IDB read transaction aborted'));
  });
}

export async function putCachedTranslations(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return;
  const db = await openDb();
  const now = Date.now();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRANSLATIONS, 'readwrite');
    const store = tx.objectStore(STORE_TRANSLATIONS);
    for (const item of entries) {
      if (!item || typeof item.key !== 'string' || typeof item.zh !== 'string') continue;
      const bytes = (item.key.length + item.zh.length) * 2 + 64;
      store.put({ key: item.key, zh: item.zh, bytes, updatedAt: now });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IDB write transaction error'));
    tx.onabort = () => reject(tx.error || new Error('IDB write transaction aborted'));
  });
  await pruneStore(db, STORE_TRANSLATIONS, TRANSLATION_TTL_MS);
}

export async function getCachedCrossref(keys) {
  if (!Array.isArray(keys) || keys.length === 0) return {};
  const db = await openDb();
  const now = Date.now();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CROSSREF, 'readonly');
    const store = tx.objectStore(STORE_CROSSREF);
    const out = {};

    for (const key of keys) {
      if (typeof key !== 'string') continue;
      const req = store.get(key);
      req.onsuccess = () => {
        const rec = req.result;
        if (!rec) return;
        const ttl = rec.miss ? CROSSREF_NEG_TTL_MS : CROSSREF_POS_TTL_MS;
        if (now - rec.updatedAt < ttl) {
          out[key] = rec.miss ? { miss: true } : { miss: false, data: rec.data };
        }
      };
    }

    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error || new Error('IDB crossref read error'));
    tx.onabort = () => reject(tx.error || new Error('IDB crossref read aborted'));
  });
}

export async function putCachedCrossref(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return;
  const db = await openDb();
  const now = Date.now();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CROSSREF, 'readwrite');
    const store = tx.objectStore(STORE_CROSSREF);
    for (const item of entries) {
      if (!item || typeof item.key !== 'string') continue;
      const payload = item.miss ? { key: item.key, miss: true, bytes: 96, updatedAt: now } : {
        key: item.key,
        miss: false,
        data: item.data,
        bytes: JSON.stringify(item.data || {}).length * 2 + 128,
        updatedAt: now,
      };
      store.put(payload);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IDB crossref write error'));
    tx.onabort = () => reject(tx.error || new Error('IDB crossref write aborted'));
  });
  await pruneStore(db, STORE_CROSSREF, CROSSREF_POS_TTL_MS);
}

async function pruneStore(db, storeName, maxTtlMs) {
  const now = Date.now();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const idx = store.index('updatedAt');
    const all = [];
    let totalBytes = 0;

    idx.openCursor().onsuccess = (ev) => {
      const cur = ev.target.result;
      if (cur) {
        const val = cur.value;
        const ttl = val.miss ? CROSSREF_NEG_TTL_MS : maxTtlMs;
        if (now - val.updatedAt >= ttl) {
          cur.delete();
        } else {
          all.push({ key: val.key, bytes: val.bytes || 200 });
          totalBytes += val.bytes || 200;
        }
        cur.continue();
      } else {
        let i = 0;
        while (totalBytes > MAX_STORE_BYTES && i < all.length) {
          store.delete(all[i].key);
          totalBytes -= all[i].bytes;
          i++;
        }
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(`IDB prune error (${storeName})`));
    tx.onabort = () => reject(tx.error || new Error(`IDB prune aborted (${storeName})`));
  });
}

async function storeStats(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    let count = 0;
    let bytes = 0;
    store.openCursor().onsuccess = (ev) => {
      const cur = ev.target.result;
      if (cur) {
        count++;
        bytes += cur.value.bytes || 200;
        cur.continue();
      }
    };
    tx.oncomplete = () => resolve({ count, bytes, maxBytes: MAX_STORE_BYTES });
    tx.onerror = () => reject(tx.error || new Error(`IDB stats error (${storeName})`));
    tx.onabort = () => reject(tx.error || new Error(`IDB stats aborted (${storeName})`));
  });
}

export async function getTranslationCacheStats() {
  const db = await openDb();
  const [tr, cr] = await Promise.all([
    storeStats(db, STORE_TRANSLATIONS),
    storeStats(db, STORE_CROSSREF),
  ]);
  return { ...tr, crossrefCount: cr.count, crossrefBytes: cr.bytes };
}

export async function clearTranslationCache() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRANSLATIONS, 'readwrite');
    tx.objectStore(STORE_TRANSLATIONS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IDB translation clear error'));
    tx.onabort = () => reject(tx.error || new Error('IDB translation clear aborted'));
  });
}

export async function clearCrossrefCache() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CROSSREF, 'readwrite');
    tx.objectStore(STORE_CROSSREF).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IDB crossref clear error'));
    tx.onabort = () => reject(tx.error || new Error('IDB crossref clear aborted'));
  });
}
