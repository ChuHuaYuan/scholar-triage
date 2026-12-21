/**
 * Official CAS International Journal Warning List matcher (year-stamped, non-cumulative).
 *
 * Hardened against Astra Round 2 findings (P0-4, P1-1, P1-3):
 * - Enforces strict `expectedType` whitelist (`''` or `'journal'` only) and rejects `nonMainTrack`.
 * - Rejects non-journal qualifiers (`(Workshop)`, `(Conference)`, `(Book Chapter)`, etc.) BEFORE matching.
 * - Enforces multi-ISSN & ISSN-vs-name consistency so `Nature` + rogue ISSN `0929-6212`
 *   NEVER attaches a warning from `Wireless Personal Communications`.
 * - Validates ISO 3297 ISSN check digits.
 */

import { hasNonJournalQualifier, isTruncatedText } from './normalize.js';
import { areJournalTitlesCompatible, normalizeIssn, normalizeJournalTitle } from './sci-matcher.js';

export class WarningMatcher {
  constructor(dataset) {
    this.meta = dataset?.meta || {};
    this.latestYear = this.meta.latestYear || 2025;
    this.entries = Array.isArray(dataset?.entries) ? dataset.entries : [];
    this.byIssn = new Map();
    this.byName = new Map();
    this._buildIndexes();
  }

  _buildIndexes() {
    // Sort descending by year so latest year takes priority when building primary map
    const sorted = [...this.entries].sort((a, b) => (b.year || 0) - (a.year || 0));
    for (const e of sorted) {
      const issn = normalizeIssn(e.issn || '', { requireValidChecksum: true });
      if (issn) {
        const arr = this.byIssn.get(issn) || [];
        arr.push(e);
        this.byIssn.set(issn, arr);
      }
      const nk = normalizeJournalTitle(e.name || '');
      if (nk) {
        const arr = this.byName.get(nk) || [];
        arr.push(e);
        this.byName.set(nk, arr);
      }
    }
  }

  match(input = {}) {
    // P0-4 & P1-1 FIX: Strict expectedType & nonMainTrack & non-journal qualifier guards
    if (input.expectedType && input.expectedType !== 'journal') return null;
    if (input.nonMainTrack) return null;

    const rawName = (input.journal || input.venue || '').trim();
    if (rawName && hasNonJournalQualifier(rawName)) return null;

    const truncated = Boolean(input.truncated) || isTruncatedText(rawName);
    const inputIssns = Array.isArray(input.issns)
      ? [...new Set(input.issns.map((x) => normalizeIssn(x, { requireValidChecksum: true })).filter(Boolean))]
      : [];

    let hits = null;

    // 1. Valid-checksum ISSN lookup with conflict checking (P1-3)
    if (inputIssns.length > 0) {
      const matchedGroups = [];
      for (const issn of inputIssns) {
        const group = this.byIssn.get(issn);
        if (group && !matchedGroups.includes(group)) {
          matchedGroups.push(group);
        }
      }
      if (matchedGroups.length > 1) return null; // multiple warning ISSNs conflict
      if (matchedGroups.length === 1) {
        const candidateGroup = matchedGroups[0];
        if (rawName && !truncated && !areJournalTitlesCompatible(rawName, candidateGroup[0].name)) {
          // e.g. rawName = "Nature", issns = ["0028-0836", "0929-6212"] -> REFUSE cross-journal warning!
          return null;
        }
        hits = candidateGroup;
      } else {
        // Explicit valid ISSNs were supplied and none matched a warning journal:
        // do NOT override explicit non-warning ISSNs with a conflicting name-only match!
        if (rawName && !truncated) {
          const nk = normalizeJournalTitle(rawName);
          const nameGroup = nk ? this.byName.get(nk) : null;
          if (nameGroup && nameGroup.length > 0) {
            const warnIssns = nameGroup
              .map((e) => normalizeIssn(e.issn || '', { requireValidChecksum: true }))
              .filter(Boolean);
            // Only allow if warning entry has no ISSN; if it has a disjoint ISSN, refuse!
            if (warnIssns.length === 0) {
              hits = nameGroup;
            }
          }
        }
      }
    } else if (!truncated && rawName) {
      const nk = normalizeJournalTitle(rawName);
      if (nk && this.byName.has(nk)) {
        hits = this.byName.get(nk);
      }
    }

    if (!hits || hits.length === 0) return null;
    const latest = hits[0];
    const isLatest = latest.year === this.latestYear;
    return {
      year: latest.year,
      name: latest.name,
      issn: latest.issn,
      reason: latest.reason,
      isLatestYear: isLatest,
      history: hits.map((h) => ({ year: h.year, reason: h.reason })),
      displayLabel: isLatest ? `⚠️ 预警(${latest.year})` : `⚠️ 曾预警(${latest.year})`,
    };
  }
}
