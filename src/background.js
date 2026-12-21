/**
 * MV3 Service Worker for ScholarTriage (v1.3.0).
 *
 * Hardened against Astra Round 2 findings:
 * - Wires unified venue entity resolution (`resolveVenueUnified`) across CCF + SCI + CN + Warning
 *   AND injects all 22k+ SCI journal titles into `CCFMatcher` for zero acronym collision (`IEEE Micro`, `AI`, etc.).
 * - Strict CrossRef work-type whitelist enforced on BOTH live lookup AND cache-hit paths (P0-4).
 * - Never writes `transient_error` / `rate_limited` as 7-day negative cache (P1-8).
 * - Fixes `isTrustedExtensionPage` so real Edge `options_page` tabs (`sender.tab` present!) are allowed
 *   while strictly rejecting external sites / arbitrary extension URLs (P1-12).
 * - Sets `truncated: true` whenever `sanitizePaperInput` clamps a >400-char venue field (P2-14).
 * - Splits `CLEAR_TRANSLATION_CACHE` vs `CLEAR_CROSSREF_CACHE` (P2-12).
 */

import { resolveArxivOffline } from './core/arxiv-parser.js';
import { CnJournalMatcher } from './core/cn-matcher.js';
import {
  buildArxivBibtex,
  fetchCrossrefBibtex,
  lookupCrossrefPaper,
  makeCrossrefCacheKey,
} from './core/crossref.js';
import {
  clearCrossrefCache,
  clearTranslationCache,
  getCachedCrossref,
  getCachedTranslations,
  getTranslationCacheStats,
  putCachedCrossref,
  putCachedTranslations,
} from './core/idb.js';
import {
  createEmptyReadingStore,
  findReadingRecord,
  reconcileImportStore,
  upsertReadingState,
} from './core/identity.js';
import { CCFMatcher } from './core/matcher.js';
import { SciMatcher } from './core/sci-matcher.js';
import {
  CorruptedReadingStoreError,
  getStorageTelemetry,
  loadRawReadingStore,
  loadReadingStore,
  loadSettings,
  saveReadingStore,
  saveSettings,
} from './core/storage.js';
import { resolveVenueUnified } from './core/venue-resolver.js';
import { WarningMatcher } from './core/warning-matcher.js';

let matcherPromise = null;
let sciMatcherPromise = null;
let cnMatcherPromise = null;
let warningMatcherPromise = null;
let externalNamesLinked = false;
let readingWriteQueue = Promise.resolve();

const ADMIN_ACTIONS = new Set([
  'SAVE_SETTINGS',
  'GET_TELEMETRY',
  'EXPORT_READING',
  'EXPORT_RAW_READING',
  'IMPORT_READING',
  'CLEAR_READING',
  'CLEAR_TRANSLATION_CACHE',
  'CLEAR_CROSSREF_CACHE',
]);

/**
 * P1-12 FIX: Verify sender is strictly THIS extension's popup or options page
 * (works even when Edge opens `options_page` inside a real tab with `sender.tab` populated!).
 */
function isTrustedExtensionPage(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (typeof sender.url !== 'string') return false;
  const allowedPages = [
    chrome.runtime.getURL('src/options.html'),
    chrome.runtime.getURL('src/popup.html'),
  ];
  return allowedPages.some(
    (base) => sender.url === base || sender.url.startsWith(`${base}?`) || sender.url.startsWith(`${base}#`)
  );
}

function getMatcher() {
  if (!matcherPromise) {
    matcherPromise = (async () => {
      const url = chrome.runtime.getURL('data/ccf-2026.json');
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`Failed to load ccf-2026.json: ${resp.status}`);
      const dataset = await resp.json();
      return new CCFMatcher(dataset);
    })().catch((err) => {
      matcherPromise = null;
      throw err;
    });
  }
  return matcherPromise;
}

function getSciMatcher() {
  if (!sciMatcherPromise) {
    sciMatcherPromise = (async () => {
      try {
        const url = chrome.runtime.getURL('data/sci-journals.json');
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const dataset = await resp.json();
        return new SciMatcher(dataset);
      } catch {
        return null;
      }
    })();
  }
  return sciMatcherPromise;
}

function getCnMatcher() {
  if (!cnMatcherPromise) {
    cnMatcherPromise = (async () => {
      try {
        const url = chrome.runtime.getURL('data/cn-journals.json');
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const dataset = await resp.json();
        return new CnJournalMatcher(dataset);
      } catch {
        return null;
      }
    })();
  }
  return cnMatcherPromise;
}

function getWarningMatcher() {
  if (!warningMatcherPromise) {
    warningMatcherPromise = (async () => {
      try {
        const url = chrome.runtime.getURL('data/warning-journals.json');
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const dataset = await resp.json();
        return new WarningMatcher(dataset);
      } catch {
        return null;
      }
    })();
  }
  return warningMatcherPromise;
}

async function getAllMatchers() {
  const [ccfMatcher, sciMatcher, cnMatcher, warningMatcher] = await Promise.all([
    getMatcher(),
    getSciMatcher(),
    getCnMatcher(),
    getWarningMatcher(),
  ]);
  // P0-1 FIX: Wire all 22k+ SCI journal full names into CCFMatcher once so real journals NEVER hit CCF abbrs!
  if (!externalNamesLinked && ccfMatcher && sciMatcher) {
    ccfMatcher.setExternalJournalNames(sciMatcher.getJournalNameSet());
    externalNamesLinked = true;
  }
  return { ccfMatcher, sciMatcher, cnMatcher, warningMatcher };
}

function enqueueReadingMutation(fn) {
  const task = readingWriteQueue.then(async () => {
    const store = await loadReadingStore();
    const result = await fn(store);
    await saveReadingStore(store);
    return result;
  });
  readingWriteQueue = task.catch(() => undefined);
  return task;
}

function clampStr(v, maxLen = 500) {
  return typeof v === 'string' ? v.slice(0, maxLen) : '';
}

function sanitizePaperInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  // P2-14 FIX: If ANY venue field exceeds 400 chars and gets clamped, automatically mark `truncated: true`!
  const venueWasClamped = ['booktitle', 'venue', 'journal', 'journalRef'].some(
    (k) => typeof raw[k] === 'string' && raw[k].length > 400
  );
  const issns = Array.isArray(raw.issns)
    ? raw.issns.filter((s) => typeof s === 'string').slice(0, 6).map((s) => s.slice(0, 20))
    : [];

  return {
    paperId: clampStr(raw.paperId, 120),
    title: clampStr(raw.title, 400),
    firstAuthorSurname: clampStr(raw.firstAuthorSurname, 80),
    url: clampStr(raw.url, 600),
    doi: clampStr(raw.doi, 200),
    publishedDoi: clampStr(raw.publishedDoi, 200),
    arxivId: clampStr(raw.arxivId, 60),
    ieeeDocId: clampStr(raw.ieeeDocId, 30),
    dblpKey: clampStr(raw.dblpKey, 160),
    dblpTrackChecked: Boolean(raw.dblpTrackChecked),
    booktitle: clampStr(raw.booktitle, 400),
    venue: clampStr(raw.venue, 400),
    journal: clampStr(raw.journal, 400),
    issns,
    pubType: clampStr(raw.pubType, 80),
    workType: clampStr(raw.workType, 40),
    expectedType: raw.expectedType === 'journal' || raw.expectedType === 'conference' ? raw.expectedType : '',
    langHint: raw.langHint === 'zh' || raw.langHint === 'en' ? raw.langHint : '',
    truncated: Boolean(raw.truncated) || venueWasClamped,
    year: typeof raw.year === 'number' && Number.isFinite(raw.year) ? raw.year : null,
    comments: clampStr(raw.comments, 600),
    journalRef: clampStr(raw.journalRef, 400),
    abstract: clampStr(raw.abstract, 2500),
  };
}

async function handleMatchBatch(msg) {
  if (!Array.isArray(msg.items)) {
    return { ok: false, error: 'items must be an array' };
  }
  const items = msg.items.slice(0, 100).map(sanitizePaperInput).filter(Boolean);
  const site = clampStr(msg.site, 40);

  let readingStore = createEmptyReadingStore();
  let readingCorrupted = false;
  const matchers = await getAllMatchers();
  try {
    readingStore = await loadReadingStore();
  } catch (err) {
    if (err instanceof CorruptedReadingStoreError) {
      readingCorrupted = true;
    } else {
      throw err;
    }
  }

  const results = items.map((item) => {
    let match;
    let sci = null;
    let cn = null;
    let warning = null;
    let codeUrls = [];

    if (site === 'arxiv') {
      const resolved = resolveArxivOffline(item, matchers.ccfMatcher);
      match = resolved.match;
      codeUrls = resolved.codeUrls;
      if (item.journalRef) {
        const unifiedJref = resolveVenueUnified(
          {
            journal: item.journalRef,
            venue: item.journalRef,
            expectedType: match?.venue?.type === 'conference' ? 'conference' : '',
            truncated: item.truncated,
          },
          matchers
        );
        sci = unifiedJref.sci;
        cn = unifiedJref.cn;
        warning = unifiedJref.warning;
      }
    } else {
      const unified = resolveVenueUnified(
        {
          dblpKey: item.dblpKey,
          dblpTrackChecked: item.dblpTrackChecked,
          booktitle: item.booktitle,
          venue: item.venue,
          journal: item.journal,
          issns: item.issns,
          pubType: item.pubType,
          workType: item.workType,
          expectedType: item.expectedType,
          langHint: item.langHint,
          truncated: item.truncated,
          fromCrossref: false,
        },
        matchers
      );
      match = unified.match;
      sci = unified.sci;
      cn = unified.cn;
      warning = unified.warning;
    }

    const readingRec = readingCorrupted ? null : findReadingRecord(readingStore, item);
    return {
      paperId: item.paperId,
      match,
      sci,
      cn,
      warning,
      codeUrls,
      reading: {
        visited: Boolean(readingRec?.visited),
        read: Boolean(readingRec?.read),
        firstVisitedAt: readingRec?.firstVisitedAt || null,
        readAt: readingRec?.readAt || null,
      },
    };
  });

  return {
    ok: true,
    meta: matchers.ccfMatcher.meta,
    sciMeta: matchers.sciMatcher?.meta || null,
    readingCorrupted,
    results,
  };
}

/**
 * On-demand Crossref enrichment for a single truncated Google Scholar paper.
 * Enforces work-type whitelist & entity resolution on BOTH live AND cached responses (P0-4, P1-8).
 */
async function handleEnrichItem(msg) {
  const settings = await loadSettings();
  if (!settings.enableCrossrefEnrich) {
    return { ok: true, skipped: true, enriched: null };
  }

  const item = sanitizePaperInput(msg.item);
  if (!item || !item.title || item.title.length < 10) {
    return { ok: true, enriched: null };
  }
  // Never enrich explicit books/patents/dissertations/newspapers (P1-2)
  if (['book', 'book-chapter', 'patent', 'dissertation', 'newspaper'].includes(item.workType)) {
    return { ok: true, skipped: true, enriched: null };
  }

  const cacheKey = makeCrossrefCacheKey(item);
  let crData = null;
  let fromCache = false;

  try {
    const cached = await getCachedCrossref([cacheKey]);
    if (cached[cacheKey]) {
      fromCache = true;
      crData = cached[cacheKey].miss ? null : cached[cacheKey].data;
    }
  } catch {
    // non-fatal
  }

  if (!fromCache) {
    const lookup = await lookupCrossrefPaper(item);
    if (lookup?.status === 'rate_limited' || lookup?.rateLimited) {
      return { ok: false, rateLimited: true, error: 'Crossref 限流，已暂停补全' };
    }
    // P1-8 FIX: Never write transient network/parse errors into 7-day negative cache!
    if (lookup?.status === 'transient_error') {
      return { ok: false, transientError: true, error: 'Crossref 请求超时或暂时异常' };
    }
    crData = lookup?.data || null;
    try {
      await putCachedCrossref([
        crData ? { key: cacheKey, miss: false, data: crData } : { key: cacheKey, miss: true },
      ]);
    } catch {
      // non-fatal
    }
  }

  if (!crData) {
    return { ok: true, enriched: null };
  }

  const matchers = await getAllMatchers();
  // P0-4 & P1-3 FIX: Run unified resolver with `fromCrossref: true` & exact `rawType` on BOTH live and cached entries!
  const unified = resolveVenueUnified(
    {
      venue: crData.containerTitle,
      journal: crData.containerTitle,
      issns: crData.issns || [],
      expectedType: crData.expectedType === 'journal' || crData.expectedType === 'conference' ? crData.expectedType : '',
      rawType: crData.rawType || '',
      langHint: 'en',
      truncated: false,
      fromCrossref: true,
    },
    matchers
  );

  return {
    ok: true,
    enriched: {
      paperId: item.paperId,
      doi: crData.doi || '',
      containerTitle: crData.containerTitle || '',
      rawType: crData.rawType || '',
      issns: crData.issns || [],
      match: unified.match,
      sci: unified.sci,
      cn: unified.cn,
      warning: unified.warning,
    },
  };
}

async function handleGetBibtex(msg) {
  const item = sanitizePaperInput(msg.item);
  if (!item) return { ok: false, error: '无效的论文数据' };

  const targetDoi = item.publishedDoi || item.doi || '';
  if (targetDoi && !/^10\.48550\/arxiv\./i.test(targetDoi)) {
    const cacheKey = `bib2:${targetDoi.toLowerCase()}`;
    try {
      const cached = await getCachedCrossref([cacheKey]);
      if (cached[cacheKey] && !cached[cacheKey].miss && cached[cacheKey].data?.bibtex) {
        return { ok: true, bibtex: cached[cacheKey].data.bibtex, source: 'cache' };
      }
    } catch {
      // non-fatal
    }

    const res = await fetchCrossrefBibtex(targetDoi);
    if (res.ok && res.bibtex) {
      try {
        await putCachedCrossref([{ key: cacheKey, miss: false, data: { bibtex: res.bibtex } }]);
      } catch {
        // non-fatal
      }
      return res;
    }
    return res;
  }

  if (item.arxivId) {
    const bib = buildArxivBibtex(item);
    if (bib) return { ok: true, bibtex: bib, source: 'arxiv-offline' };
  }

  return { ok: false, error: '当前条目缺少 DOI 或 arXiv ID，建议使用原站自带“引用”按钮' };
}

export async function handleMessage(msg, sender) {
  if (!msg || typeof msg.type !== 'string') {
    return { ok: false, error: 'Invalid message' };
  }

  if (ADMIN_ACTIONS.has(msg.type) && !isTrustedExtensionPage(sender)) {
    return { ok: false, error: `Action ${msg.type} requires trusted extension page` };
  }

  switch (msg.type) {
    case 'GET_SETTINGS': {
      const settings = await loadSettings();
      return { ok: true, settings };
    }
    case 'SAVE_SETTINGS': {
      const settings = await saveSettings(msg.patch || {});
      return { ok: true, settings };
    }
    case 'MATCH_BATCH': {
      return await handleMatchBatch(msg);
    }
    case 'ENRICH_ITEM': {
      return await handleEnrichItem(msg);
    }
    case 'GET_BIBTEX': {
      return await handleGetBibtex(msg);
    }
    case 'MARK_VISITED': {
      const cleanItem = sanitizePaperInput(msg.item);
      if (!cleanItem) return { ok: false, error: 'Invalid paper item' };
      const rec = await enqueueReadingMutation((store) =>
        upsertReadingState(store, cleanItem, { visited: true })
      );
      if (!rec) {
        return {
          ok: false,
          unidentifiable: true,
          error: '该条目缺少可持久化身份标识（无 DOI / arXiv / DBLP / IEEE ID 或足够长标题）',
        };
      }
      return { ok: true, reading: { visited: rec.visited, read: rec.read } };
    }
    case 'TOGGLE_READ': {
      const cleanItem = sanitizePaperInput(msg.item);
      if (!cleanItem) return { ok: false, error: 'Invalid paper item' };
      const rec = await enqueueReadingMutation((store) => {
        const existing = findReadingRecord(store, cleanItem);
        const nextRead = typeof msg.read === 'boolean' ? msg.read : !existing?.read;
        return upsertReadingState(store, cleanItem, { read: nextRead });
      });
      if (!rec) {
        return {
          ok: false,
          unidentifiable: true,
          error: '该条目缺少可持久化身份标识，无法保存已读状态',
        };
      }
      return { ok: true, reading: { visited: rec.visited, read: rec.read } };
    }
    case 'GET_TRANSLATIONS': {
      if (!Array.isArray(msg.keys)) return { ok: false, error: 'keys must be an array' };
      const keys = msg.keys
        .slice(0, 100)
        .filter((k) => typeof k === 'string' && k.length > 0 && k.length <= 400);
      const map = await getCachedTranslations(keys);
      return { ok: true, translations: map };
    }
    case 'PUT_TRANSLATIONS': {
      if (!Array.isArray(msg.entries)) return { ok: false, error: 'entries must be an array' };
      const entries = msg.entries
        .slice(0, 100)
        .filter(
          (e) =>
            e &&
            typeof e.key === 'string' &&
            e.key.length > 0 &&
            e.key.length <= 400 &&
            typeof e.zh === 'string' &&
            e.zh.length > 0 &&
            e.zh.length <= 600
        )
        .map((e) => ({ key: e.key, zh: e.zh }));
      await putCachedTranslations(entries);
      return { ok: true };
    }
    case 'GET_TELEMETRY': {
      await readingWriteQueue;
      const [{ ccfMatcher, sciMatcher }, storage, cache] = await Promise.all([
        getAllMatchers(),
        getStorageTelemetry(),
        getTranslationCacheStats(),
      ]);
      return { ok: true, meta: ccfMatcher.meta, sciMeta: sciMatcher?.meta || null, storage, cache };
    }
    case 'EXPORT_READING': {
      await readingWriteQueue;
      const store = await loadReadingStore();
      return { ok: true, data: store };
    }
    case 'EXPORT_RAW_READING': {
      await readingWriteQueue;
      const raw = await loadRawReadingStore();
      return { ok: true, data: raw };
    }
    case 'IMPORT_READING': {
      const task = readingWriteQueue.then(async () => {
        const current = await loadReadingStore();
        const { store: merged, importedCount } = reconcileImportStore(current, msg.data);
        await saveReadingStore(merged);
        return importedCount;
      });
      readingWriteQueue = task.catch(() => undefined);
      const importedCount = await task;
      return { ok: true, importedCount };
    }
    case 'CLEAR_READING': {
      const task = readingWriteQueue.then(async () => {
        await saveReadingStore(createEmptyReadingStore());
      });
      readingWriteQueue = task.catch(() => undefined);
      await task;
      return { ok: true };
    }
    case 'CLEAR_TRANSLATION_CACHE': {
      await clearTranslationCache();
      return { ok: true };
    }
    case 'CLEAR_CROSSREF_CACHE': {
      await clearCrossrefCache();
      return { ok: true };
    }
    default:
      return { ok: false, error: `Unsupported action: ${msg.type}` };
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) {
      sendResponse({ ok: false, error: 'Unauthorized sender' });
      return false;
    }
    handleMessage(msg, sender)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  });
}
