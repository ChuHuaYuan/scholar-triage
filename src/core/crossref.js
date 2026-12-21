/**
 * Crossref Polite Pool enrichment & BibTeX client.
 *
 * Hardened against Astra Round 2 findings (P0-3, P0-4, P1-8, P1-9, P2-1, P2-2, P2-3, P2-4):
 * - True concurrency-capped (`MAX_CONCURRENT = 2`) & backoff-aware FIFO queue: re-checks
 *   `backoffUntil` before every dispatch so 429 genuinely halts queued requests!
 * - Strict candidate verifier (`selectVerifiedCrossrefCandidate`):
 *   * Rejects known DOI conflicts immediately.
 *   * Rejects explicit first-author surname conflicts unconditionally (no `sim >= 0.96` bypass,
 *     no substring `Smith` -> `Smithson` false matches).
 *   * Preserves 1-char tokens and Part/Edition/Version/Roman-numeral markers (`Part I` != `Part V`).
 *   * Requires both exact year & first author on short/generic titles; requires long specific title
 *     when both year and author are absent.
 *   * Checks ALL near-top candidates (within 4 points) by distinct DOI for ambiguity.
 * - Strict CrossRef work-type whitelist: ONLY `journal-article` -> `'journal'` and
 *   `proceedings-article` -> `'conference'`; all other types -> `'unsupported'` (NEVER `''`!).
 * - Cache key `cr2:` includes title + year + firstAuthorSurname + knownDoi (invalidates stale v1).
 * - Separates `verified_match`, `verified_miss`, `rate_limited`, `transient_error` so network
 *   failures are NEVER cached for 7 days.
 * - Hardened BibTeX validator (balanced braces, citekey, required fields, DOI consistency) +
 *   offline arXiv BibTeX normalizes full URLs and never fabricates current year when unknown.
 */

import { decodeHtmlEntities, normalizeDoi, normalizePaperTitle } from './normalize.js';

const CROSSREF_API = 'https://api.crossref.org/works';
const POLITE_MAILTO = 'scholar-triage@users.noreply.github.com';
const MIN_INTERVAL_MS = 480; // ~2.08 req/s safely within Crossref polite pool limits
const MAX_CONCURRENT = 2;
const REQUEST_TIMEOUT_MS = 8500;

let activeCount = 0;
let nextStartAt = 0;
let backoffUntil = 0;
let consecutive429 = 0;
let drainTimer = null;
const waitQueue = [];
const inflightByKey = new Map();

function stripDiacritics(str) {
  return decodeHtmlEntities(String(str || ''))
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function titleTokenList(normTitle) {
  // Keep 1-char alphanumeric tokens so Roman numerals ("I", "V") and version markers are NEVER dropped (P0-3)
  return normTitle.split(' ').filter(Boolean);
}

/**
 * Extract distinguishing Part / Edition / Volume / Version / trailing Roman or numeric markers
 * so `Network Routing in Space Part I` and `... Part V` NEVER match (P0-3).
 */
function extractVersionMarkers(normTitle) {
  const markers = [];
  const partRe = /\b(?:part|pt|volume|vol|section|sec|phase|edition|ed|version|ver|series)\s+([ivx]+|\d+|[a-z])\b/g;
  let m;
  while ((m = partRe.exec(normTitle)) !== null) {
    markers.push(`p:${m[1]}`);
  }
  const tokens = titleTokenList(normTitle);
  const last = tokens[tokens.length - 1] || '';
  if (/^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x|\d+)$/.test(last)) {
    markers.push(`end:${last}`);
  }
  return markers.join('|');
}

export function computeTitleSimilarity(queryTitle, candTitle) {
  const a = normalizePaperTitle(queryTitle);
  const b = normalizePaperTitle(candTitle);
  if (!a || !b) return 0;
  if (a === b) return 1.0;

  // Hard reject if version/part/edition markers exist and differ (`Part I` vs `Part V`)
  const mA = extractVersionMarkers(a);
  const mB = extractVersionMarkers(b);
  if ((mA || mB) && mA !== mB) return 0;

  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen / maxLen < 0.78) return 0;

  const listA = titleTokenList(a);
  const listB = titleTokenList(b);
  if (listA.length === 0 || listB.length === 0) return 0;

  // Multiset (bag-of-words) Jaccard preserving single-char tokens & counts
  const countsA = new Map();
  const countsB = new Map();
  for (const t of listA) countsA.set(t, (countsA.get(t) || 0) + 1);
  for (const t of listB) countsB.set(t, (countsB.get(t) || 0) + 1);

  let inter = 0;
  let union = 0;
  const allKeys = new Set([...countsA.keys(), ...countsB.keys()]);
  for (const k of allKeys) {
    const ca = countsA.get(k) || 0;
    const cb = countsB.get(k) || 0;
    inter += Math.min(ca, cb);
    union += Math.max(ca, cb);
  }
  return union > 0 ? inter / union : 0;
}

function extractCrossrefYear(item) {
  for (const field of ['published-print', 'published-online', 'issued', 'created']) {
    const parts = item?.[field]?.['date-parts'];
    if (Array.isArray(parts) && Array.isArray(parts[0]) && typeof parts[0][0] === 'number') {
      return parts[0][0];
    }
  }
  return null;
}

/**
 * P0-4 FIX: Strict CrossRef work-type whitelist.
 * ONLY `journal-article` -> `'journal'` and `proceedings-article` -> `'conference'`.
 * Everything else (`book`, `book-chapter`, `posted-content`, `journal-issue`, etc.) -> `'unsupported'`.
 */
export function extractCrossrefType(rawType) {
  const t = String(rawType || '').toLowerCase().trim();
  if (t === 'journal-article') return 'journal';
  if (t === 'proceedings-article') return 'conference';
  return 'unsupported';
}

function normalizeSurnameTokens(raw) {
  return stripDiacritics(raw)
    .split(/[\s\-–—']+/)
    .map((p) => p.replace(/[^a-z0-9]/g, ''))
    .filter((p) => p.length >= 2);
}

/**
 * P0-3 FIX: Strict first-author surname check (NO substring matching like Smith -> Smithson,
 * checks first author specifically against `expectedSurname`).
 */
function firstAuthorMatches(candAuthors, expectedSurname) {
  const targetParts = normalizeSurnameTokens(expectedSurname);
  if (targetParts.length === 0) return null; // caller did not supply surname
  if (!Array.isArray(candAuthors) || candAuthors.length === 0) return null; // CrossRef missing author list

  const first = candAuthors[0];
  const famRaw = first?.family || first?.name || '';
  const famJoined = stripDiacritics(famRaw).replace(/[^a-z0-9]/g, '');
  const famParts = normalizeSurnameTokens(famRaw);
  const targetJoined = targetParts.join('');
  if (!famJoined) return null;

  // Exact match on full surname OR exact token match on hyphenated/compound surname boundary
  if (famJoined === targetJoined) return true;
  if (targetParts.length === 1 && famParts.includes(targetJoined)) return true;
  if (famParts.length === 1 && targetParts.includes(famJoined)) return true;
  return false;
}

/**
 * Pure verification of Crossref candidate list against query paper metadata.
 * Exported for deterministic unit tests.
 */
export function selectVerifiedCrossrefCandidate(query, items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const qTitle = (query.title || '').trim();
  const normQ = normalizePaperTitle(qTitle);
  const qWords = titleTokenList(normQ);
  // Reject ultra-short / single-word titles like "satellite" or "Introduction"
  if (normQ.length < 10 || qWords.length < 2) return null;

  const qYear = Number.isFinite(query.year) ? query.year : null;
  const qSurname = (query.firstAuthorSurname || '').trim();
  const qDoi = normalizeDoi(query.doi || query.publishedDoi || '');
  const isShortOrGenericTitle = qWords.length < 4 || normQ.length < 24;
  const hasNoAnchorMeta = qYear === null && !qSurname && !qDoi;

  // Without year, author, or DOI, refuse short/medium titles completely
  if (hasNoAnchorMeta && (qWords.length < 6 || normQ.length < 40)) {
    return null;
  }

  const scored = [];
  for (const item of items.slice(0, 5)) {
    const candDoi = normalizeDoi(typeof item.DOI === 'string' ? item.DOI : '');
    // P0-3 FIX: Known DOI conflict -> hard reject immediately!
    if (qDoi && candDoi && candDoi !== qDoi) {
      continue;
    }

    const candTitle = Array.isArray(item.title) ? item.title[0] : item.title || '';
    const sim = computeTitleSimilarity(qTitle, candTitle);
    if (sim < 0.85) continue;
    if (hasNoAnchorMeta && sim < 0.96) continue;

    const candYear = extractCrossrefYear(item);
    if (qYear !== null && candYear !== null && Math.abs(candYear - qYear) > 1) {
      continue;
    }

    const authOk = firstAuthorMatches(item.author, qSurname);
    // P0-3 FIX: Explicit first-author mismatch ALWAYS rejects (NEVER bypassed by sim >= 0.96!)
    if (authOk === false) continue;

    // P0-3 FIX: Short/generic titles (e.g. "Deep Learning: A Survey", "Introduction ...") require BOTH exact year & author (or matching DOI)
    if (isShortOrGenericTitle && !qDoi) {
      if (authOk !== true || qYear === null || candYear !== qYear) {
        continue;
      }
    }
    // If author was provided but Crossref omitted author metadata AND year cannot confirm, refuse
    if (qSurname && authOk === null && (qYear === null || candYear !== qYear) && !qDoi) {
      continue;
    }

    const rawContainer = Array.isArray(item['container-title'])
      ? item['container-title'].find((s) => typeof s === 'string' && s.trim()) || ''
      : typeof item['container-title'] === 'string'
        ? item['container-title']
        : '';
    const containerTitle = decodeHtmlEntities(rawContainer).replace(/\s+/g, ' ').trim();
    const issns = Array.isArray(item.ISSN) ? item.ISSN.filter((s) => typeof s === 'string') : [];
    if (!containerTitle && issns.length === 0) continue;

    let score = sim * 100;
    if (qDoi && candDoi === qDoi) score += 40;
    if (authOk === true) score += 12;
    if (qYear !== null && candYear === qYear) score += 6;
    if (issns.length > 0) score += 2;

    scored.push({
      score,
      sim,
      authOk,
      result: {
        doi: candDoi,
        containerTitle,
        issns,
        expectedType: extractCrossrefType(item.type),
        rawType: String(item.type || '').toLowerCase(),
        year: candYear,
      },
    });
  }

  if (scored.length === 0) return null;
  if (hasNoAnchorMeta && scored.length > 1) return null;

  scored.sort((a, b) => b.score - a.score);

  // P0-3 FIX: Check ALL near-top candidates (within 4 points) by distinct DOI!
  // Refuses both same-container different-DOI ties AND 3-way ties!
  const topScore = scored[0].score;
  const topDoi = scored[0].result.doi;
  const topContainer = normalizePaperTitle(scored[0].result.containerTitle);
  for (let i = 1; i < scored.length; i++) {
    if (topScore - scored[i].score >= 4) break;
    const otherDoi = scored[i].result.doi;
    const otherContainer = normalizePaperTitle(scored[i].result.containerTitle);
    if ((topDoi && otherDoi && topDoi !== otherDoi) || topContainer !== otherContainer) {
      return null;
    }
  }

  return scored[0].result;
}

function scheduleDrain() {
  if (drainTimer || waitQueue.length === 0) return;
  if (activeCount >= MAX_CONCURRENT) return;

  const now = Date.now();
  const readyAt = Math.max(nextStartAt, backoffUntil);
  const delay = Math.max(0, readyAt - now);

  drainTimer = setTimeout(() => {
    drainTimer = null;
    drainQueue();
  }, delay);
}

function drainQueue() {
  while (activeCount < MAX_CONCURRENT && waitQueue.length > 0) {
    const now = Date.now();
    const readyAt = Math.max(nextStartAt, backoffUntil);
    if (now < readyAt) {
      scheduleDrain();
      return;
    }
    const next = waitQueue.shift();
    activeCount++;
    nextStartAt = now + MIN_INTERVAL_MS;
    next.resolve();
  }
  if (waitQueue.length > 0) {
    scheduleDrain();
  }
}

/**
 * True concurrency-limited (`<= 2`), rate-limited (`>= 480ms` gap), backoff-respecting slot guard (P1-9).
 */
async function withRateLimitedSlot(fn) {
  await new Promise((resolve) => {
    waitQueue.push({ resolve });
    drainQueue();
  });
  try {
    return await fn();
  } finally {
    activeCount = Math.max(0, activeCount - 1);
    drainQueue();
  }
}

export function _resetRateLimiterForTest() {
  activeCount = 0;
  nextStartAt = 0;
  backoffUntil = 0;
  consecutive429 = 0;
  if (drainTimer) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }
  waitQueue.length = 0;
  inflightByKey.clear();
}

/**
 * P1-8 FIX: v2 cache key (`cr2:`) includes normalized title + year + firstAuthorSurname + knownDoi,
 * preventing cross-author cache poisoning and invalidating legacy untrusted v1 `cr:` entries.
 */
export function makeCrossrefCacheKey(query) {
  const norm = normalizePaperTitle(query?.title || '').slice(0, 220);
  const yr = Number.isFinite(query?.year) ? query.year : '';
  const auth = normalizeSurnameTokens(query?.firstAuthorSurname || '').join('-').slice(0, 40);
  const doi = normalizeDoi(query?.doi || query?.publishedDoi || '').slice(0, 120);
  return `cr2:${norm}|${yr}|${auth}|${doi}`;
}

export async function lookupCrossrefPaper(query) {
  const cacheKey = makeCrossrefCacheKey(query);
  if (!query?.title || query.title.trim().length < 10) {
    return { status: 'verified_miss', rateLimited: false, data: null };
  }
  if (inflightByKey.has(cacheKey)) {
    return inflightByKey.get(cacheKey);
  }

  const promise = withRateLimitedSlot(async () => {
    const parts = [query.title.trim()];
    if (query.firstAuthorSurname) parts.push(query.firstAuthorSurname.trim());
    if (Number.isFinite(query.year)) parts.push(String(query.year));

    const params = new URLSearchParams({
      'query.bibliographic': parts.join(' '),
      rows: '5',
      select: 'DOI,title,container-title,ISSN,type,published-print,published-online,issued,author',
      mailto: POLITE_MAILTO,
    });

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const resp = await fetch(`${CROSSREF_API}?${params.toString()}`, {
        signal: ctrl.signal,
        headers: { Accept: 'application/json' },
      });
      if (resp.status === 429 || resp.status >= 500) {
        consecutive429 = Math.min(consecutive429 + 1, 4);
        backoffUntil = Date.now() + 2000 * Math.pow(2, consecutive429 - 1);
        return { status: 'rate_limited', rateLimited: true, data: null };
      }
      if (!resp.ok) {
        return { status: 'transient_error', rateLimited: false, data: null };
      }
      consecutive429 = 0;
      const json = await resp.json();
      const items = json?.message?.items;
      if (!Array.isArray(items)) {
        return { status: 'transient_error', rateLimited: false, data: null };
      }
      const best = selectVerifiedCrossrefCandidate(query, items);
      return best
        ? { status: 'verified_match', rateLimited: false, data: best }
        : { status: 'verified_miss', rateLimited: false, data: null };
    } catch {
      // P1-8 FIX: Network/timeout/parse failure returns `transient_error` — NEVER cached as a 7-day miss!
      return { status: 'transient_error', rateLimited: false, data: null };
    } finally {
      clearTimeout(timer);
    }
  });

  inflightByKey.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    inflightByKey.delete(cacheKey);
  }
}

/**
 * Hardened BibTeX validator (P2-1):
 * - Blocks HTML error pages.
 * - Verifies balanced `{` / `}` braces across the whole entry.
 * - Verifies valid `@type{citekey,` header (no spaces in citekey).
 * - Requires `title =` AND at least one bibliographic field (`author|editor|year|journal|booktitle|eprint|doi`).
 * - If `expectedDoi` is provided and BibTeX carries a `doi =` field, enforces DOI equality!
 */
export function isValidBibtex(text, expectedDoi = '') {
  if (typeof text !== 'string') return false;
  const t = text.trim();
  if (t.length < 24 || t.length > 16000) return false;
  if (/^\s*<!doctype|^\s*<html/i.test(t)) return false;

  const headerMatch = t.match(/^@([a-z][a-z0-9_-]*)\s*\{\s*([^\s,{}]+)\s*,/i);
  if (!headerMatch) return false;
  if (!t.endsWith('}')) return false;

  // Check balanced braces (depth starts at 0, reaches 1 at header `{`, never < 0, closes back to 0 at end)
  let depth = 0;
  let sawOpen = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '{') {
      depth++;
      sawOpen = true;
    } else if (ch === '}') {
      depth--;
      if (depth < 0) return false;
      if (sawOpen && depth === 0 && i < t.length - 1) {
        // Trailing non-whitespace after top-level closing brace (unless a second @entry follows)
        const rest = t.slice(i + 1).trim();
        if (rest && !rest.startsWith('@')) return false;
      }
    }
  }
  if (!sawOpen || depth !== 0) return false;

  const hasTitle = /\btitle\s*=\s*[{"']/i.test(t);
  const hasBibField = /\b(?:author|editor|year|journal|booktitle|eprint|publisher|doi)\s*=\s*[{"'\d]/i.test(t);
  if (!hasTitle || !hasBibField) return false;

  const normExpected = normalizeDoi(expectedDoi);
  if (normExpected) {
    const doiFieldMatch = t.match(/\bdoi\s*=\s*(?:\{([^}]+)\}|"([^"]+)")/i);
    if (doiFieldMatch) {
      const returnedDoi = normalizeDoi(doiFieldMatch[1] || doiFieldMatch[2] || '');
      if (returnedDoi && returnedDoi !== normExpected) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Fetch BibTeX for a bare DOI via Crossref's official transform endpoint (reuses api.crossref.org).
 */
export async function fetchCrossrefBibtex(rawDoi) {
  const bareDoi = normalizeDoi(rawDoi);
  if (!bareDoi) return { ok: false, error: '无效的 DOI' };

  return withRateLimitedSlot(async () => {
    const url = `${CROSSREF_API}/${encodeURIComponent(bareDoi)}/transform/application/x-bibtex?mailto=${encodeURIComponent(POLITE_MAILTO)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const resp = await fetch(url, {
        signal: ctrl.signal,
        headers: { Accept: 'application/x-bibtex' },
      });
      if (resp.status === 429 || resp.status >= 500) {
        consecutive429 = Math.min(consecutive429 + 1, 4);
        backoffUntil = Date.now() + 2000 * Math.pow(2, consecutive429 - 1);
      }
      if (!resp.ok) {
        return { ok: false, error: `Crossref 返回 HTTP ${resp.status}（可改用原站官方导出）` };
      }
      const raw = decodeHtmlEntities(await resp.text()).trim();
      if (!isValidBibtex(raw, bareDoi)) {
        return { ok: false, error: '返回内容未通过 BibTeX 结构/DOI 校验，已拦截' };
      }
      return { ok: true, bibtex: raw, source: 'crossref' };
    } catch (err) {
      return { ok: false, error: `BibTeX 请求超时或失败：${err?.message || '网络异常'}` };
    } finally {
      clearTimeout(timer);
    }
  });
}

function normalizeBareArxivId(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const s = raw.trim();
  const mNew = s.match(/(?:arxiv:|\/abs\/|\/pdf\/|^)(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?/i);
  if (mNew) return mNew[1];
  const mOld = s.match(/(?:arxiv:|\/abs\/|\/pdf\/|^)([a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v\d+)?(?:\.pdf)?/i);
  if (mOld) return mOld[1].toLowerCase();
  return '';
}

function yearFromBareArxivId(id) {
  const m = String(id || '').match(/^(\d{2})\d{2}\./);
  return m ? 2000 + Number(m[1]) : null;
}

/**
 * Pure offline BibTeX generator for arXiv preprints without formal DOI (P2-2):
 * - Always normalizes full URLs (e.g. `https://arxiv.org/pdf/2401.12345v2.pdf`) to bare ID (`2401.12345`).
 * - NEVER fabricates the current year when year is unknown (omits `year` field if absent).
 */
export function buildArxivBibtex({ arxivId, title, year, url }) {
  const cleanId = normalizeBareArxivId(arxivId);
  if (!cleanId) return null;
  const key = `arxiv_${cleanId.replace(/[^a-z0-9]/gi, '_')}`;
  const safeTitle = String(title || 'Untitled').replace(/[{}]/g, '').trim();
  const resolvedYear =
    Number.isFinite(year) && year >= 1990 && year <= 2099 ? year : yearFromBareArxivId(cleanId);
  const safeUrl = url && /^https?:\/\//i.test(url) ? url : `https://arxiv.org/abs/${cleanId}`;
  const lines = [`@misc{${key},`, `  title={${safeTitle}},`];
  if (resolvedYear !== null) {
    lines.push(`  year={${resolvedYear}},`);
  }
  lines.push(`  eprint={${cleanId}},`);
  lines.push(`  archivePrefix={arXiv},`);
  lines.push(`  url={${safeUrl}}`);
  lines.push(`}`);
  return lines.join('\n');
}
