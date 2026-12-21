/**
 * Unified Venue Entity Resolver across CCF 2026, CAS 2025/JCR 2024 (SCI),
 * CCF 2025 Chinese High-Quality Journals (T1/T2/T3), and CAS International Warning Lists.
 *
 * Closes Astra Round 2 P0-1, P0-4, P0-5, P1-1, P1-2, P1-3, P1-4:
 * - Enforces a strict work-type whitelist:
 *   * CrossRef path (`fromCrossref: true`): ONLY `journal-article` (journal CCF, SCI, CN, Warning)
 *     and `proceedings-article` (conference CCF ONLY) may receive formal ratings.
 *     `book`, `book-chapter`, `posted-content`, `journal-issue`, `""` -> zero ratings.
 *   * Offline path: explicit non-article `workType` (`book`, `patent`, `dissertation`,
 *     `newspaper`, `preprint`, `report`, `other`) -> zero ratings.
 * - Resolves journal identity (ISSN <-> Name consistency & duplicate-name disambiguation) ONCE
 *   and shares that single verified identity across SCI, Warning, CN, and CCF so mixed badges
 *   (e.g. Nature + rogue warning ISSN, or Argentine JCST + Chinese JCST CCF-B/T1) are IMPOSSIBLE.
 * - Never lets a weak CCF abbreviation override a real untruncated SCI journal (`IEEE Micro`).
 */

import { detectNonMainTrack, hasNonJournalQualifier } from './normalize.js';

const BLOCKED_OFFLINE_WORK_TYPES = new Set([
  'book',
  'book-chapter',
  'patent',
  'dissertation',
  'newspaper',
  'preprint',
  'report',
  'other',
  'unsupported',
]);

function makeUnknownMatch(reason = '') {
  return {
    status: 'unknown',
    rank: null,
    candidateRank: null,
    nonMainTrack: false,
    trackVerified: false,
    trackLabels: [],
    venue: null,
    candidates: [],
    displayLabel: '',
    reason: reason || '未命中 CCF 2026 目录',
    matchSource: 'none',
  };
}

/**
 * Resolve all 4 academic rating dimensions consistently for a single paper record.
 */
export function resolveVenueUnified(
  input = {},
  { ccfMatcher = null, sciMatcher = null, cnMatcher = null, warningMatcher = null } = {}
) {
  const fromCrossref = Boolean(input.fromCrossref);
  const rawType = String(input.rawType || '').toLowerCase().trim();
  const workType = String(input.workType || '').toLowerCase().trim();

  // 1. Strict work-type whitelist (P0-4 & P1-2 & P1-4)
  let forcedExpectedType =
    input.expectedType === 'journal' || input.expectedType === 'conference' ? input.expectedType : '';

  if (fromCrossref) {
    if (rawType === 'journal-article') {
      forcedExpectedType = 'journal';
    } else if (rawType === 'proceedings-article') {
      forcedExpectedType = 'conference';
    } else {
      return {
        match: makeUnknownMatch(`CrossRef 作品类型 (${rawType || 'unknown'}) 不在期刊/会议正式评级白名单内`),
        sci: null,
        cn: null,
        warning: null,
      };
    }
  } else if (workType && BLOCKED_OFFLINE_WORK_TYPES.has(workType)) {
    return {
      match: makeUnknownMatch(`非期刊/会议作品类型 (${workType})，不参与自动评级`),
      sci: null,
      cn: null,
      warning: null,
    };
  }

  const vText = (input.booktitle || input.journal || input.venue || '').trim();
  const issns = Array.isArray(input.issns) ? input.issns : [];
  const truncated = Boolean(input.truncated);
  const trackFlags = detectNonMainTrack(vText, input.pubType || '');

  // 2. Resolve journal entity FIRST (checks multi-ISSN conflict, ISSN<->Name conflict, duplicate-name ambiguity)
  let sciEntity = { status: 'none', journal: null, reason: '' };
  if (sciMatcher && forcedExpectedType !== 'conference') {
    sciEntity = sciMatcher.resolveEntity({
      issns,
      journal: input.journal || vText,
      venue: vText,
      expectedType: forcedExpectedType,
      truncated,
      nonMainTrack: trackFlags.nonMain && !trackFlags.onlyWorkshop,
    });
  }

  // P1-3 FIX: If explicit ISSNs conflict with each other or contradict the journal name, refuse all journal ratings!
  if (sciEntity.status === 'conflict') {
    return {
      match: makeUnknownMatch(sciEntity.reason || 'ISSN 与刊名存在实体冲突，已暂停自动评级'),
      sci: null,
      cn: null,
      warning: null,
    };
  }

  // 3. CCF 2026 matching (with shared ISSN & external journal collision protection)
  let match = makeUnknownMatch();
  if (ccfMatcher) {
    match = ccfMatcher.matchVenue({
      dblpKey: input.dblpKey || '',
      booktitle: input.booktitle || '',
      venue: input.venue || '',
      journal: input.journal || '',
      issns,
      pubType: input.pubType || '',
      expectedType: forcedExpectedType,
      truncated,
      dblpTrackChecked: Boolean(input.dblpTrackChecked),
    });
  }

  // Determine trustworthy effective type for journal-only matchers:
  // P0-1 FIX: NEVER let a weak abbreviation match override an already-resolved real SCI journal!
  let effJournalType = forcedExpectedType;
  if (!effJournalType && match?.status === 'confirmed' && match?.venue?.type) {
    const trustedConfSources = new Set([
      'dblp-key+booktitle',
      'dblp-shared-disambiguated',
      'dblp-journal-key',
      'full-name',
      'abbr-proceedings-lead',
    ]);
    if (trustedConfSources.has(match.matchSource) || sciEntity.status !== 'matched') {
      effJournalType = match.venue.type;
    }
  }

  const nonMainJournal = Boolean(match?.nonMainTrack) || (trackFlags.nonMain && !trackFlags.onlyWorkshop) || hasNonJournalQualifier(vText);

  // 4. Finalize SCI result under resolved effective type
  let sci = null;
  if (effJournalType !== 'conference' && !nonMainJournal && sciEntity.status === 'matched') {
    sci = sciEntity.journal;
  }

  // 5. CCF 2025 Chinese/Domestic High-Quality Journal Tier (T1/T2/T3)
  let cn = null;
  if (cnMatcher && effJournalType !== 'conference' && !nonMainJournal) {
    // Use resolved SCI entity ISSNs if available for extra cross-catalog consistency
    const resolvedIssns = sci?.issns?.length ? sci.issns : issns;
    cn = cnMatcher.match({
      journal: input.journal || vText,
      venue: vText,
      issns: resolvedIssns,
      expectedType: effJournalType,
      nonMainTrack: nonMainJournal,
      langHint: input.langHint || '',
      truncated,
    });
  }

  // 6. CAS International Warning List (strictly bound to the same disambiguated journal identity!)
  let warning = null;
  if (warningMatcher && effJournalType !== 'conference' && !nonMainJournal) {
    const resolvedIssns = sci?.issns?.length ? sci.issns : issns;
    const resolvedName = sci?.name || input.journal || vText;
    warning = warningMatcher.match({
      issns: resolvedIssns,
      journal: resolvedName,
      expectedType: effJournalType,
      nonMainTrack: nonMainJournal,
      truncated: sci ? false : truncated,
    });
  }

  return { match, sci, cn, warning };
}
