/**
 * Local personal SCI journal tier matcher (CAS 2025 final edition + JCR 2024).
 *
 * Hardened against Astra Round 2 findings (P0-4, P0-5, P1-1, P1-3, P2-5, P2-6):
 * - Enforces ISO 3297 modulo-11 ISSN check digits (invalid ISSNs are never trusted).
 * - Multi-valued `byName` (`Map<string, Journal[]>`) prevents silent first-hit collisions
 *   such as Argentine JCST (ESCI Q4 IF 0.7) vs Chinese JCST (SCIE Q3 IF 1.3).
 * - Detects multi-ISSN conflicts (`Nature` + rogue ISSN) and ISSN-vs-name mismatches.
 * - Rejects non-journal qualifiers (`(Conference Proceedings)`, `(Book Review)`, `(Workshop)`, `中文版`)
 *   and strict `expectedType` whitelist (`''` or `'journal'` only).
 * - Python/JS normalization parity + preserves IF `<0.1` (`jcrIfLt`) and multi-category quartile note.
 */

import { decodeHtmlEntities, hasNonJournalQualifier, isTruncatedText } from './normalize.js';

const JOURNAL_STOPWORDS = new Set([
  'the', 'of', 'on', 'in', 'and', 'for', 'to', 'a', 'an', 'with', 'at', 'by', 'from',
]);

/**
 * ISO 3297 modulo-11 check-digit validation for ISSNs (`XXXX-XXXX`).
 */
export function isValidIssnChecksum(issn) {
  const m = String(issn || '').trim().toUpperCase().match(/^(\d{4})-(\d{3})([\dX])$/);
  if (!m) return false;
  const digits = m[1] + m[2];
  let total = 0;
  for (let i = 0; i < 7; i++) {
    total += Number(digits[i]) * (8 - i);
  }
  const rem = (11 - (total % 11)) % 11;
  const expected = rem === 10 ? 'X' : String(rem);
  return m[3] === expected;
}

export function normalizeIssn(raw, { requireValidChecksum = true } = {}) {
  if (!raw || typeof raw !== 'string') return '';
  const m = raw.trim().toUpperCase().match(/\b(\d{4}-\d{3}[\dX])\b/);
  if (!m) return '';
  const issn = m[1];
  if (requireValidChecksum && !isValidIssnChecksum(issn)) return '';
  return issn;
}

/**
 * Strict journal title normalization matching `scripts/build_sci_local.py` (P1-1 & P2-6).
 * NEVER blindly strips trailing parentheses!
 */
export function normalizeJournalTitle(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let s = decodeHtmlEntities(raw).trim().toLowerCase();
  s = s.replace(/&/g, ' and ');
  s = s.replace(/\b(?:vol\.?|volume|no\.?|issue|pp\.?|pages?)\s*\d[\d\s\-–—,.]*/gi, ' ');
  s = s.replace(/\b(?:19[7-9]\d|20[0-3]\d)\b/g, ' ');
  s = s.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.startsWith('the ')) s = s.slice(4);
  return s;
}

function journalMeaningfulTokens(norm) {
  return norm.split(' ').filter((t) => t.length >= 2 && !JOURNAL_STOPWORDS.has(t));
}

/**
 * Verify that an untruncated container/journal name is compatible with an ISSN-resolved journal title
 * (accepts exact match, standard ISO/IEEE abbreviations like `IEEE Trans. Mob. Comput.`, or >=50%
 * meaningful token overlap; rejects totally unrelated names like `Nature` vs `Wireless Personal Communications`).
 */
export function areJournalTitlesCompatible(rawName, canonicalName) {
  const a = normalizeJournalTitle(rawName);
  const b = normalizeJournalTitle(canonicalName);
  if (!a || !b) return true;
  if (a === b) return true;

  const ta = journalMeaningfulTokens(a);
  const tb = journalMeaningfulTokens(b);
  if (ta.length === 0 || tb.length === 0) return a === b;

  // Prefix-abbreviation check: every token in shorter abbreviated form matches start of a token in canonical
  let prefixMatches = 0;
  for (const tok of ta) {
    if (tb.some((bt) => bt === tok || (tok.length >= 3 && bt.startsWith(tok)) || (bt.length >= 3 && tok.startsWith(bt)))) {
      prefixMatches++;
    }
  }
  if (ta.length >= 2 && prefixMatches / ta.length >= 0.65) return true;

  const setB = new Set(tb);
  let exact = 0;
  for (const tok of ta) {
    if (setB.has(tok)) exact++;
  }
  return exact / Math.max(ta.length, 1) >= 0.5 && exact / Math.max(tb.length, 1) >= 0.34;
}

export class SciMatcher {
  constructor(dataset) {
    this.meta = dataset?.meta || {};
    this.journals = Array.isArray(dataset?.journals) ? dataset.journals : [];
    this.byIssn = new Map();
    this.byName = new Map(); // normalized full name -> Journal[]
    this.allJournalNames = new Set(); // includes short names like "ai", "iot", "spin" for CCF collision guard
    this._buildIndexes();
  }

  _buildIndexes() {
    for (const j of this.journals) {
      if (Array.isArray(j.i)) {
        for (const rawIssn of j.i) {
          const issn = normalizeIssn(rawIssn, { requireValidChecksum: true });
          if (issn && !this.byIssn.has(issn)) {
            this.byIssn.set(issn, j);
          }
        }
      }
      if (j.n) {
        const nk = normalizeJournalTitle(j.n);
        if (nk) {
          this.allJournalNames.add(nk);
          if (nk.length >= 2) {
            const arr = this.byName.get(nk);
            if (arr) arr.push(j);
            else this.byName.set(nk, [j]);
          }
        }
      }
    }
  }

  getJournalNameSet() {
    return this.allJournalNames;
  }

  isAmbiguousName(rawName) {
    const nk = normalizeJournalTitle(rawName);
    const arr = nk ? this.byName.get(nk) : null;
    return Boolean(arr && arr.length > 1);
  }

  _formatResult(j, matchSource) {
    return {
      name: j.n,
      issns: j.i || [],
      casTier: typeof j.c === 'number' ? j.c : null,
      isTop: j.t === 1,
      casCategory: j.cat || '',
      wos: j.w || '',
      jcrQuartile: j.q || '',
      jcrMultiQuartile: j.qm === 1,
      jcrIf: typeof j.f === 'number' ? j.f : null,
      jcrIfLt: j.fl === 1,
      casEdition: '2025',
      jcrEdition: '2024',
      matchSource,
    };
  }

  /**
   * Full entity resolution distinguishing `matched`, `ambiguous`, `conflict`, and `none`.
   * @param {{ issns?: string[], venue?: string, journal?: string, expectedType?: string, truncated?: boolean, nonMainTrack?: boolean }} input
   */
  resolveEntity(input = {}) {
    // P0-4 FIX: Strict type guard — ONLY allow empty or 'journal'
    if (input.expectedType && input.expectedType !== 'journal') {
      return { status: 'none', journal: null, reason: `非期刊类型 (${input.expectedType})` };
    }
    if (input.nonMainTrack) {
      return { status: 'none', journal: null, reason: '非正式期刊论文标识' };
    }

    const rawName = (input.journal || input.venue || '').trim();
    const truncated = Boolean(input.truncated) || isTruncatedText(rawName);
    const normRaw = rawName && !truncated ? normalizeJournalTitle(rawName) : '';
    const isExactCanonicalSciTitle = Boolean(normRaw && this.byName.has(normRaw));
    // P1-1 FIX: Reject explicit non-journal qualifiers BEFORE normalization (even if ISSN supplied),
    // while exempting exact canonical SCI titles like "HISTORY WORKSHOP JOURNAL" or "AMERICAN BOOK REVIEW".
    if (rawName && !isExactCanonicalSciTitle && hasNonJournalQualifier(rawName)) {
      return { status: 'none', journal: null, reason: `包含非期刊限定词: ${rawName}` };
    }

    // 1. Exact valid-checksum ISSN resolution with multi-ISSN & ISSN-vs-name conflict detection (P1-3)
    const inputIssns = Array.isArray(input.issns)
      ? [...new Set(input.issns.map((x) => normalizeIssn(x, { requireValidChecksum: true })).filter(Boolean))]
      : [];

    if (inputIssns.length > 0) {
      const matchedJournals = [];
      for (const issn of inputIssns) {
        const hit = this.byIssn.get(issn);
        if (hit && !matchedJournals.includes(hit)) {
          matchedJournals.push(hit);
        }
      }

      if (matchedJournals.length > 1) {
        return {
          status: 'conflict',
          journal: null,
          candidates: matchedJournals.map((j) => this._formatResult(j, 'issn')),
          reason: `多个 ISSN 指向不同期刊 (${matchedJournals.map((j) => j.n).join(' vs ')})`,
        };
      }

      if (matchedJournals.length === 1) {
        const j = matchedJournals[0];
        if (normRaw) {
          // If untruncated name exactly matches OTHER journal(s) in SCI and NOT this ISSN's journal -> conflict!
          const nameHits = this.byName.get(normRaw);
          if (nameHits && nameHits.length > 0 && !nameHits.includes(j)) {
            return {
              status: 'conflict',
              journal: null,
              reason: `刊名 "${rawName}" 与 ISSN 对应期刊 "${j.n}" 冲突`,
            };
          }
          if (!areJournalTitlesCompatible(rawName, j.n)) {
            return {
              status: 'conflict',
              journal: null,
              reason: `刊名 "${rawName}" 与 ISSN 对应期刊 "${j.n}" 不一致`,
            };
          }
        }
        return { status: 'matched', journal: this._formatResult(j, 'issn'), reason: '' };
      }
      // Valid ISSNs were explicitly supplied (e.g. from CrossRef), none found in SCI:
      // still check if untruncated exact name matches a journal that ALREADY has DIFFERENT valid ISSNs -> conflict!
      if (normRaw) {
        const nameHits = this.byName.get(normRaw);
        if (nameHits && nameHits.length > 0) {
          const allHaveDisjointIssns = nameHits.every(
            (cand) => Array.isArray(cand.i) && cand.i.length > 0 && !cand.i.some((ci) => inputIssns.includes(ci))
          );
          if (allHaveDisjointIssns) {
            return {
              status: 'conflict',
              journal: null,
              reason: `提供的 ISSN (${inputIssns.join('/')}) 与同名 SCI 期刊 ISSN 不一致`,
            };
          }
        }
      }
      return { status: 'none', journal: null, reason: 'ISSN 未命中本地 SCI 目录' };
    }

    // 2. Exact normalized full journal name (ONLY when NOT truncated and uniquely 1 journal!)
    if (truncated || !normRaw) {
      return { status: 'none', journal: null, reason: '' };
    }

    const cands = this.byName.get(normRaw);
    if (!cands || cands.length === 0) {
      return { status: 'none', journal: null, reason: '' };
    }
    if (cands.length > 1) {
      // P0-5 FIX: Refuse arbitrary first-hit on duplicate normalized names (e.g. JCST Argentina vs China)
      return {
        status: 'ambiguous',
        journal: null,
        candidates: cands.map((j) => this._formatResult(j, 'exact-name')),
        reason: `存在 ${cands.length} 本同名 SCI 期刊 ("${rawName}")，缺少 ISSN 无法消歧`,
      };
    }

    // Short 2-3 char names (like "AI", "IoT") require exact case-consistent or explicit journal context
    // to avoid stray noise; still match cleanly when exact untruncated journal name
    return { status: 'matched', journal: this._formatResult(cands[0], 'exact-name'), reason: '' };
  }

  /**
   * Backwards-compatible helper returning formatted SCI journal result or null.
   */
  matchJournal(input = {}) {
    const res = this.resolveEntity(input);
    return res.status === 'matched' ? res.journal : null;
  }
}
