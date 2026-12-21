/**
 * Cross-site paper identity normalization & safe reconciliation.
 *
 * Hardened against Astra Round 1 & Round 2 findings (P0-5, P0-6, P1-11, P2-4, P2-13):
 * - Strong keys (`doi:`, `arxiv:`, `dblp:`, `ieee:`) vs weak key (`title:`).
 * - Checks `hasStrongIdentityConflict` (covering `doi`, `arxiv`, `dblp`, `ieee`) BOTH after
 *   strong-key hits AND during title-only matching & import reconciliation so conflicting DOIs
 *   sharing an arXiv/DBLP key NEVER merge or inherit each other's read state!
 * - Shared balanced-parenthesis `normalizeDoi()` preserves DOIs like `10.1234/abc(2025)`.
 * - Caps `titleKey` at 320 chars (`VALID_KEY_RE` allows up to 380) so long titles round-trip cleanly.
 * - O(N) incremental index maintenance in `reconcileImportStore` + `areIndexesConsistent()` validator.
 */

import { normalizeDoi, normalizePaperTitle } from './normalize.js';

export { normalizeDoi };

export function normalizeArxivId(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const s = raw.trim();
  const mNew = s.match(/(?:arxiv:|\/abs\/|\/pdf\/|^)(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?/i);
  if (mNew) return mNew[1];
  const mOld = s.match(/(?:arxiv:|\/abs\/|\/pdf\/|^)([a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v\d+)?(?:\.pdf)?/i);
  if (mOld) return mOld[1].toLowerCase();
  return '';
}

export function normalizeIeeeDocId(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const m = raw.match(/(?:\/document\/|^)(\d{5,12})(?:\/|$|[?#])/);
  return m ? m[1] : '';
}

export function normalizeDblpRecKey(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const s = raw.trim().replace(/^\/+|\/+$/g, '');
  if (/^(?:conf|journals|series)\/[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(s)) {
    return s.toLowerCase();
  }
  return '';
}

export function extractIdentityParts(item = {}) {
  const doi = normalizeDoi(item.publishedDoi || item.doi || item.url || '');
  const arxivId = normalizeArxivId(item.arxivId || item.url || '');
  const dblpRec = normalizeDblpRecKey(item.dblpKey || '');
  const ieeeId = normalizeIeeeDocId(item.ieeeDocId || item.url || '');
  const normTitle = normalizePaperTitle(item.title || '');

  const strongKeys = [];
  if (doi && !/^10\.48550\/arxiv\./i.test(doi)) strongKeys.push(`doi:${doi}`);
  if (arxivId) strongKeys.push(`arxiv:${arxivId}`);
  if (dblpRec) strongKeys.push(`dblp:${dblpRec}`);
  if (ieeeId) strongKeys.push(`ieee:${ieeeId}`);

  // P1-11 FIX: Cap normalized title key to 320 chars so it ALWAYS satisfies VALID_KEY_RE on export -> import
  const cappedTitle = normTitle.slice(0, 320).trim();
  const titleKey = cappedTitle.length >= 12 ? `title:${cappedTitle}` : '';
  return {
    doi: doi && !/^10\.48550\/arxiv\./i.test(doi) ? doi : '',
    arxivId,
    dblpRec,
    ieeeId,
    strongKeys,
    titleKey,
    allKeys: titleKey ? [...strongKeys, titleKey] : [...strongKeys],
  };
}

export function buildIdentityKeys(item = {}) {
  return extractIdentityParts(item).allKeys;
}

export function createEmptyReadingStore() {
  return { version: 2, records: {}, keyIndex: {}, titleIndex: {} };
}

function getStrongMap(keys) {
  const map = new Map(); // prefix ('doi'|'arxiv'|'dblp'|'ieee') -> Set(value)
  for (const k of keys || []) {
    if (typeof k !== 'string') continue;
    const idx = k.indexOf(':');
    if (idx <= 0) continue;
    const prefix = k.slice(0, idx);
    if (prefix === 'title') continue;
    if (!map.has(prefix)) map.set(prefix, new Set());
    map.get(prefix).add(k.slice(idx + 1));
  }
  return map;
}

/**
 * P1-11 FIX: Two papers conflict if BOTH carry formal DOIs that differ, OR differing arXiv IDs,
 * OR differing DBLP record keys, OR differing IEEE doc IDs!
 */
export function hasStrongIdentityConflict(keysA, keysB) {
  const a = getStrongMap(keysA);
  const b = getStrongMap(keysB);
  for (const prefix of ['doi', 'arxiv', 'dblp', 'ieee']) {
    const sa = a.get(prefix);
    const sb = b.get(prefix);
    if (sa && sb && sa.size > 0 && sb.size > 0) {
      let overlap = false;
      for (const val of sa) {
        if (sb.has(val)) {
          overlap = true;
          break;
        }
      }
      if (!overlap) return true;
    }
  }
  return false;
}

function addRecordToIndexes(store, rid, rec) {
  if (!rec || typeof rec !== 'object') return;
  const keys = Array.isArray(rec.keys) ? rec.keys : [];
  for (const k of keys) {
    if (typeof k !== 'string') continue;
    if (k.startsWith('title:')) {
      if (!store.titleIndex[k]) store.titleIndex[k] = [];
      if (!store.titleIndex[k].includes(rid)) store.titleIndex[k].push(rid);
    } else if (
      k.startsWith('doi:') ||
      k.startsWith('arxiv:') ||
      k.startsWith('dblp:') ||
      k.startsWith('ieee:')
    ) {
      // Preserve first-writer mapping if another record already claims a shared secondary key,
      // while always indexing unique primary keys cleanly.
      if (!store.keyIndex[k] || !store.records[store.keyIndex[k]]) {
        store.keyIndex[k] = rid;
      }
    }
  }
}

export function rebuildIndexes(store) {
  store.keyIndex = {};
  store.titleIndex = {};
  for (const [rid, rec] of Object.entries(store.records || {})) {
    addRecordToIndexes(store, rid, rec);
  }
  store.version = 2;
  return store;
}

/**
 * P1-11 FIX: Verify stored `keyIndex` & `titleIndex` actually match `store.records`
 * (catches tampered/poisoned/stale index pointers on load!).
 */
export function areIndexesConsistent(store) {
  if (!store || !store.records || typeof store.records !== 'object' || Array.isArray(store.records)) {
    return false;
  }
  if (!store.keyIndex || typeof store.keyIndex !== 'object' || Array.isArray(store.keyIndex)) {
    return false;
  }
  if (!store.titleIndex || typeof store.titleIndex !== 'object' || Array.isArray(store.titleIndex)) {
    return false;
  }

  for (const [k, rid] of Object.entries(store.keyIndex)) {
    const rec = store.records[rid];
    if (!rec || !Array.isArray(rec.keys) || !rec.keys.includes(k)) {
      return false;
    }
  }
  for (const [tk, rids] of Object.entries(store.titleIndex)) {
    if (!Array.isArray(rids)) return false;
    for (const rid of rids) {
      const rec = store.records[rid];
      if (!rec || !Array.isArray(rec.keys) || !rec.keys.includes(tk)) {
        return false;
      }
    }
  }
  // Ensure every record's strong keys and title keys are indexed
  for (const [rid, rec] of Object.entries(store.records)) {
    if (!rec || !Array.isArray(rec.keys)) return false;
    for (const k of rec.keys) {
      if (typeof k !== 'string') continue;
      if (k.startsWith('title:')) {
        if (!Array.isArray(store.titleIndex[k]) || !store.titleIndex[k].includes(rid)) return false;
      } else if (
        k.startsWith('doi:') ||
        k.startsWith('arxiv:') ||
        k.startsWith('dblp:') ||
        k.startsWith('ieee:')
      ) {
        if (!store.keyIndex[k] || !store.records[store.keyIndex[k]]) return false;
      }
    }
  }
  return true;
}

export function findReadingRecord(store, item) {
  if (!store || !store.records) return null;
  const parts = extractIdentityParts(item);

  // 1. Strong key lookup first — MUST still check strong-identity conflicts across ALL keys (P1-11)!
  for (const sk of parts.strongKeys) {
    const rid = store.keyIndex?.[sk];
    if (rid && store.records[rid]) {
      const rec = store.records[rid];
      if (!hasStrongIdentityConflict(parts.strongKeys, rec.keys)) {
        return rec;
      }
    }
  }

  // 2. Weak title lookup ONLY when uniquely 1 compatible record exists (zero strong conflicts!)
  if (parts.titleKey) {
    const candIds = store.titleIndex?.[parts.titleKey] || [];
    const compatible = candIds
      .map((rid) => store.records[rid])
      .filter((rec) => rec && !hasStrongIdentityConflict(parts.strongKeys, rec.keys));
    if (compatible.length === 1) {
      return compatible[0];
    }
  }

  return null;
}

function mergeTwoRecords(target, source) {
  target.visited = Boolean(target.visited || source.visited);

  const tFirst = Number.isFinite(target.firstVisitedAt) ? target.firstVisitedAt : null;
  const sFirst = Number.isFinite(source.firstVisitedAt) ? source.firstVisitedAt : null;
  target.firstVisitedAt =
    tFirst !== null && sFirst !== null ? Math.min(tFirst, sFirst) : tFirst ?? sFirst;

  const tLast = Number.isFinite(target.lastVisitedAt) ? target.lastVisitedAt : null;
  const sLast = Number.isFinite(source.lastVisitedAt) ? source.lastVisitedAt : null;
  target.lastVisitedAt =
    tLast !== null && sLast !== null ? Math.max(tLast, sLast) : tLast ?? sLast;

  // Resolve manual read state by newest readUpdatedAt (fallback readAt)
  const tUpd = Number.isFinite(target.readUpdatedAt)
    ? target.readUpdatedAt
    : Number.isFinite(target.readAt)
      ? target.readAt
      : -1;
  const sUpd = Number.isFinite(source.readUpdatedAt)
    ? source.readUpdatedAt
    : Number.isFinite(source.readAt)
      ? source.readAt
      : -1;

  if (sUpd > tUpd) {
    target.read = Boolean(source.read);
    target.readAt = Number.isFinite(source.readAt) ? source.readAt : target.read ? sUpd : null;
    target.readUpdatedAt = sUpd >= 0 ? sUpd : null;
  } else if (sUpd === tUpd && source.read && !target.read) {
    target.read = true;
    target.readAt = Number.isFinite(source.readAt) ? source.readAt : target.readAt;
    target.readUpdatedAt = sUpd >= 0 ? sUpd : target.readUpdatedAt;
  }

  if (source.title && (!target.title || source.title.length > target.title.length)) {
    target.title = String(source.title).slice(0, 300);
  }
  if (source.url && !target.url) {
    target.url = String(source.url).slice(0, 500);
  }

  for (const k of source.keys || []) {
    if (typeof k === 'string' && !target.keys.includes(k)) {
      target.keys.push(k);
    }
  }
}

export function upsertReadingState(store, item, patch = {}, now = Date.now()) {
  if (!store.titleIndex || !store.keyIndex) rebuildIndexes(store);
  const parts = extractIdentityParts(item);
  if (parts.allKeys.length === 0) return null;

  // 1. Collect compatible records matching strong keys (P1-11: reject any record with conflicting DOI/arXiv/DBLP/IEEE!)
  const strongMatchedIds = [];
  for (const sk of parts.strongKeys) {
    const rid = store.keyIndex[sk];
    const rec = rid ? store.records[rid] : null;
    if (
      rec &&
      !strongMatchedIds.includes(rid) &&
      !hasStrongIdentityConflict(parts.strongKeys, rec.keys)
    ) {
      strongMatchedIds.push(rid);
    }
  }

  // 2. Collect compatible title-matched records (ONLY if no strong identity conflict!)
  const matchedIds = [...strongMatchedIds];
  if (parts.titleKey) {
    const titleIds = store.titleIndex[parts.titleKey] || [];
    const compatibleTitleIds = titleIds.filter((rid) => {
      const rec = store.records[rid];
      if (!rec) return false;
      if (hasStrongIdentityConflict(parts.strongKeys, rec.keys)) return false;
      for (const sid of strongMatchedIds) {
        if (hasStrongIdentityConflict(store.records[sid].keys, rec.keys)) return false;
      }
      return true;
    });
    if (compatibleTitleIds.length === 1 && !matchedIds.includes(compatibleTitleIds[0])) {
      matchedIds.push(compatibleTitleIds[0]);
    }
  }

  let target;
  if (matchedIds.length === 0) {
    let newId = parts.strongKeys[0] || parts.titleKey;
    if (store.records[newId]) {
      let n = 2;
      while (store.records[`${newId}#${n}`]) n++;
      newId = `${newId}#${n}`;
    }
    target = {
      id: newId,
      title: String(item.title || '').slice(0, 300),
      url: String(item.url || '').slice(0, 500),
      keys: [...parts.allKeys],
      visited: false,
      read: false,
      firstVisitedAt: null,
      lastVisitedAt: null,
      readAt: null,
      readUpdatedAt: null,
    };
    store.records[newId] = target;
  } else {
    const primaryId = matchedIds[0];
    target = store.records[primaryId];
    for (let i = 1; i < matchedIds.length; i++) {
      const secId = matchedIds[i];
      const sec = store.records[secId];
      if (!sec) continue;
      if (hasStrongIdentityConflict(target.keys, sec.keys)) continue;
      mergeTwoRecords(target, sec);
      delete store.records[secId];
    }
  }

  for (const k of parts.allKeys) {
    if (!target.keys.includes(k)) target.keys.push(k);
  }
  if (item.title && (!target.title || item.title.length > target.title.length)) {
    target.title = String(item.title).slice(0, 300);
  }
  if (item.url && !target.url) {
    target.url = String(item.url).slice(0, 500);
  }

  if (patch.visited === true) {
    target.visited = true;
    target.firstVisitedAt =
      Number.isFinite(target.firstVisitedAt) ? Math.min(target.firstVisitedAt, now) : now;
    target.lastVisitedAt =
      Number.isFinite(target.lastVisitedAt) ? Math.max(target.lastVisitedAt, now) : now;
  }
  if (typeof patch.read === 'boolean') {
    target.read = patch.read;
    target.readAt = patch.read ? now : null;
    target.readUpdatedAt = now;
  }

  rebuildIndexes(store);
  return target;
}

const VALID_KEY_RE = /^(?:doi|arxiv|dblp|ieee|title):.{2,380}$/;

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function validTs(v) {
  return v === null || v === undefined ? null : typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/**
 * Validate and atomically merge an exported reading backup into a cloned copy of `currentStore`.
 * - Enforces strong-identity conflict checks on import too (P1-11).
 * - Maintains indexes incrementally in O(N) instead of O(N^2) per-record rebuilds (P2-13).
 */
export function reconcileImportStore(currentStore, incoming) {
  if (!isPlainObject(incoming)) {
    throw new Error('备份顶层必须是 JSON 对象');
  }
  if (incoming.version !== 1 && incoming.version !== 2) {
    throw new Error(`不支持的备份版本号：${String(incoming.version)}`);
  }
  if (!isPlainObject(incoming.records)) {
    throw new Error('备份缺少有效的 records 对象（不可为数组）');
  }

  const entries = Object.entries(incoming.records);
  if (entries.length > 50000) {
    throw new Error('备份记录数超过安全上限 (50000)');
  }

  const working = structuredClone(currentStore || createEmptyReadingStore());
  rebuildIndexes(working);

  let importedCount = 0;
  for (const [, rawRec] of entries) {
    if (!isPlainObject(rawRec)) {
      throw new Error('备份包含非对象记录项');
    }
    if (typeof rawRec.visited !== 'boolean' || typeof rawRec.read !== 'boolean') {
      throw new Error('记录的 visited 和 read 必须为严格布尔值');
    }
    if (!Array.isArray(rawRec.keys) || rawRec.keys.length === 0) {
      throw new Error('记录缺少有效的 keys 数组');
    }

    const cleanKeys = [];
    for (const rawK of rawRec.keys) {
      if (typeof rawK !== 'string') {
        throw new Error(`记录包含非法标识键：${String(rawK).slice(0, 60)}`);
      }
      // Normalize overlong legacy `title:` keys symmetrically with extractIdentityParts
      const k = rawK.startsWith('title:') ? `title:${rawK.slice(6, 326).trim()}` : rawK;
      if (!VALID_KEY_RE.test(k)) {
        throw new Error(`记录包含非法标识键：${String(rawK).slice(0, 60)}`);
      }
      if (!cleanKeys.includes(k)) cleanKeys.push(k);
    }

    const firstVisitedAt = validTs(rawRec.firstVisitedAt);
    const lastVisitedAt = validTs(rawRec.lastVisitedAt);
    const readAt = validTs(rawRec.readAt);
    const readUpdatedAt = validTs(rawRec.readUpdatedAt);
    if (
      firstVisitedAt === undefined ||
      lastVisitedAt === undefined ||
      readAt === undefined ||
      readUpdatedAt === undefined
    ) {
      throw new Error('记录包含非法时间戳');
    }

    const cleanRec = {
      id: cleanKeys[0],
      title: typeof rawRec.title === 'string' ? rawRec.title.slice(0, 300) : '',
      url: typeof rawRec.url === 'string' ? rawRec.url.slice(0, 500) : '',
      keys: cleanKeys,
      visited: rawRec.visited,
      read: rawRec.read,
      firstVisitedAt,
      lastVisitedAt,
      readAt,
      readUpdatedAt: readUpdatedAt !== null ? readUpdatedAt : readAt,
    };

    const strongKeys = cleanKeys.filter((k) => !k.startsWith('title:'));
    const titleKeys = cleanKeys.filter((k) => k.startsWith('title:'));

    // P1-11 FIX: Filter strong-key matches by conflict check on import too!
    const matchedIds = [];
    for (const sk of strongKeys) {
      const rid = working.keyIndex[sk];
      const rec = rid ? working.records[rid] : null;
      if (rec && !matchedIds.includes(rid) && !hasStrongIdentityConflict(strongKeys, rec.keys)) {
        matchedIds.push(rid);
      }
    }
    if (matchedIds.length === 0 && titleKeys.length > 0) {
      const compat = [];
      for (const tk of titleKeys) {
        for (const rid of working.titleIndex[tk] || []) {
          const rec = working.records[rid];
          if (rec && !hasStrongIdentityConflict(strongKeys, rec.keys) && !compat.includes(rid)) {
            compat.push(rid);
          }
        }
      }
      if (compat.length === 1) matchedIds.push(compat[0]);
    }

    if (matchedIds.length === 0) {
      let nid = cleanRec.id;
      if (working.records[nid]) {
        let n = 2;
        while (working.records[`${nid}#${n}`]) n++;
        nid = `${nid}#${n}`;
      }
      cleanRec.id = nid;
      working.records[nid] = cleanRec;
      addRecordToIndexes(working, nid, cleanRec);
    } else {
      const primaryId = matchedIds[0];
      const target = working.records[primaryId];
      mergeTwoRecords(target, cleanRec);
      for (let i = 1; i < matchedIds.length; i++) {
        const secId = matchedIds[i];
        const sec = working.records[secId];
        if (sec && !hasStrongIdentityConflict(target.keys, sec.keys)) {
          mergeTwoRecords(target, sec);
          delete working.records[secId];
        }
      }
      // Incremental index update for merged target
      for (const k of target.keys) {
        if (k.startsWith('title:')) {
          if (!working.titleIndex[k]) working.titleIndex[k] = [];
          if (!working.titleIndex[k].includes(primaryId)) working.titleIndex[k].push(primaryId);
        } else if (
          k.startsWith('doi:') ||
          k.startsWith('arxiv:') ||
          k.startsWith('dblp:') ||
          k.startsWith('ieee:')
        ) {
          working.keyIndex[k] = primaryId;
        }
      }
    }

    importedCount++;
  }

  // Final single O(N) canonical index cleanup
  rebuildIndexes(working);
  return { store: working, importedCount };
}
