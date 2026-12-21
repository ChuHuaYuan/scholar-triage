/**
 * Hardened Four-State CCF 2026 Matching Engine:
 *   confirmed | probable | ambiguous | unknown
 *
 * Hardened against Astra Round 1 & Round 2 findings (P0-1, P0-2, P0-3, P0-5, P0-7, P1-1, P1-6, P1-8):
 * 1. Cross-catalog SCI journal collision guard: real non-CCF journals (`IEEE Micro`, `AI`,
 *    `HEALTH`, `SPIN`, `IoT`, plus all 22k+ SCI journal names when wired) NEVER confirm via
 *    Stage 3 CCF acronym rules.
 * 2. Strict proceedings-lead rule: requires verified Proceedings + matching Publisher + Acronym
 *    AND verified venue-fullName remainder tokens with ZERO unexplained foreign words;
 *    book chapters / technical reports / abstracts ALWAYS return `unknown`.
 * 3. ISSN verification & duplicate-name disambiguation: `Journal of Computer Science and Technology`
 *    requires ISSN (China `1000-9000` -> CCF-B; Argentina `1666-6046` -> unknown; no ISSN -> ambiguous).
 * 4. Tightened DBLP shared-series & booktitle verification: explicit `(ISMB)`/`HotSec` recognition,
 *    strict conference-keyword + token-ratio guard (`Computer Communications` & `Intelligent Systems` blocked),
 *    `journals/pvldb` (`Proc. VLDB Endow.`) journal-carrier exception, and IWQoS full Workshop alias fixed.
 * 5. `trackVerified` flag distinguishes verified main-track / proceedings-section entries from
 *    bare DBLP search-list series hits where short papers are unlabeled.
 */

import {
  AMBIGUOUS_SHORT_ABBRS,
  decodeHtmlEntities,
  detectNonMainTrack,
  extractDblpSeriesKey,
  extractVenueAbbrCandidates,
  isTruncatedText,
  normalizeVenueName,
  stripVenueEnvelope,
} from './normalize.js';
import { normalizeIssn, normalizeJournalTitle } from './sci-matcher.js';

const RANK_ORDER = { A: 1, B: 2, C: 3 };
const STOPWORDS = new Set([
  'the', 'of', 'on', 'in', 'and', 'for', 'to', 'a', 'an', 'with', 'at', 'by',
  'international', 'annual', 'conference', 'symposium', 'workshop', 'proceedings',
  'transactions', 'journal', 'ieee', 'acm', 'usenix', 'ifip', 'siam', 'cvf',
]);

// Known real non-CCF SCI journal full names that collide with CCF acronyms (P0-1 built-in fallback)
export const BUILT_IN_JOURNAL_ABBR_COLLISIONS = new Set([
  'ieee micro',
  'ai',
  'health',
  'spin',
  'iot',
]);

// Allowed bibliographic society/edition words in IEEE/ACM multi-sentence proceedings subtitles (Segment 2+)
const PROCEEDINGS_SUBTITLE_WORDS = new Set([
  'annual', 'joint', 'society', 'societies', 'computer', 'communications',
  'electronics', 'engineers', 'association', 'computing', 'machinery',
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth',
  'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth',
  'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth',
  'sigcomm', 'sigplan', 'sigops', 'sigmod', 'sigkdd', 'sigir', 'sigchi',
  'siggraph', 'sigsoft', 'sigsac', 'sigmobile', 'sigmetrics', 'sigarch',
  'cat', 'no', 'vol', 'volume', 'part', 'isbn', 'issn',
]);

const HARD_NON_VENUE_KEYS = new Set(['technical_report', 'book_content']);

function summarizeCandidate(v) {
  return {
    id: v.id,
    abbr: v.abbr,
    fullName: v.fullName,
    rank: v.rank,
    type: v.type,
    dblpKeys: v.dblpKeys || [],
    issns: v.issns || [],
    isIndependentWorkshop: Boolean(v.isIndependentWorkshop),
  };
}

function dedupeVenues(list) {
  const seen = new Set();
  const out = [];
  for (const v of list) {
    if (!seen.has(v.id)) {
      seen.add(v.id);
      out.push(v);
    }
  }
  return out;
}

function inferExpectedType(venueText, hintType = '') {
  if (hintType === 'journal' || hintType === 'conference') return hintType;
  const t = (venueText || '').toLowerCase();
  if (!t) return '';
  if (/\b(?:transactions|trans\.|journal|letters|magazine|surveys|review)\b/.test(t)) {
    return 'journal';
  }
  if (/\b(?:proceedings|proc\.|conference|symposium|workshop|congress|meeting)\b/.test(t)) {
    return 'conference';
  }
  return '';
}

function extractPublishers(text) {
  const s = String(text || '');
  const found = new Set();
  if (/\bIEEE\b/i.test(s)) found.add('IEEE');
  if (/\bACM\b/i.test(s)) found.add('ACM');
  if (/\bUSENIX\b/i.test(s)) found.add('USENIX');
  if (/\bIFIP\b/i.test(s)) found.add('IFIP');
  if (/\bSIAM\b/i.test(s)) found.add('SIAM');
  return found;
}

function hasPublisherConflict(venueText, venue) {
  const inputPubs = extractPublishers(venueText);
  if (inputPubs.size === 0) return false;
  const venuePubs = extractPublishers([venue.fullName, ...(venue.aliases || [])].join(' '));
  if (venuePubs.size === 0) return false;
  for (const p of inputPubs) {
    if (venuePubs.has(p)) return false;
  }
  return true;
}

function hasPublisherContext(venueText, abbr) {
  if (!venueText || !abbr) return false;
  const escaped = abbr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b(?:IEEE\\/ACM|IEEE|ACM|USENIX|IFIP|SIAM)\\s+${escaped}\\b`, 'i').test(venueText);
}

function isBareOrPublisherAbbr(venueText, abbr) {
  if (!venueText || !abbr) return false;
  const cleaned = String(venueText)
    .replace(/\b(?:19[7-9]\d|20[0-3]\d)\b/g, ' ')
    .replace(/['’]\d{2}\b/g, ' ')
    .replace(/\b\d+(?:st|nd|rd|th)\b/gi, ' ')
    .replace(/^\s*(?:in\s+)?(?:proc\.?|proceedings)(?:\s+of)?(?:\s+the)?\s+/i, '')
    .replace(/^\s*(?:IEEE\/ACM|IEEE|ACM|USENIX|IFIP|SIAM)\s+/i, '')
    .replace(/\b(?:conference|symposium|annual|vol\.?\s*\d+|part\s+[ivx\d]+)\b/gi, ' ')
    .replace(/[^A-Za-z0-9+\-&/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.toUpperCase() === abbr.toUpperCase();
}

function meaningfulTokens(normStr) {
  return normStr
    .split(' ')
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

function hasConferenceKeyword(text) {
  return /\b(?:proceedings|proc\.?|conference|symposium|workshop|congress|meeting|colloquium)\b/i.test(text || '');
}

function hasVenueIssnConflict(inputIssns, venue) {
  if (!Array.isArray(inputIssns) || inputIssns.length === 0) return false;
  if (!Array.isArray(venue.issns) || venue.issns.length === 0) return false;
  const normInput = inputIssns.map((x) => normalizeIssn(x, { requireValidChecksum: true })).filter(Boolean);
  if (normInput.length === 0) return false;
  const normVenue = new Set(venue.issns.map((x) => normalizeIssn(x, { requireValidChecksum: true })).filter(Boolean));
  if (normVenue.size === 0) return false;
  return !normInput.some((i) => normVenue.has(i));
}

/**
 * Determine whether `workshop` in `venueText` is solely the independent workshop's own title,
 * NOT an appended sub-workshop (e.g. "IWQoS Workshop on Embedded AI" must NOT be exempted!).
 * P1-6 FIX: Normalizes both input and venue names symmetrically via `stripVenueEnvelope`.
 */
function isWorkshopExemptForVenue(venue, venueText, trackFlags) {
  if (!trackFlags.onlyWorkshop || !venue.isIndependentWorkshop) return false;
  const normInput = stripVenueEnvelope(venueText);
  const rawNames = [venue.fullName, ...(venue.aliases || [])];
  const venueNames = rawNames.map(stripVenueEnvelope);
  const venueNamesSimple = rawNames.map(normalizeVenueName);
  // 1. Exact normalized name match (fixes IWQoS "IEEE/ACM International Workshop on Quality of Service")
  if (venueNames.includes(normInput) || venueNamesSimple.includes(normInput)) return true;
  // 2. Bare/publisher abbr match (e.g. "HotNets 2024", "APNet 2025")
  if (venue.abbr && isBareOrPublisherAbbr(venueText, venue.abbr)) return true;
  // 3. Reject appended sub-workshops like "<ABBR> Workshop on <Other Topic>"
  if (/\bworkshop\s+on\b/i.test(venueText)) {
    const afterOn = normalizeVenueName(venueText.split(/\bworkshop\s+on\b/i)[1] || '');
    const ownMatches = venueNamesSimple.some((vn) => vn.includes(afterOn) && afterOn.length >= 6);
    if (!ownMatches) return false;
  }
  return false;
}

/**
 * Strip ONLY known track words (Poster, Demo, Workshop, Short-Paper, Findings, Companion, etc.)
 * to verify whether the underlying venue identity belongs to `venue` before emitting `nonMainTrack` (P0-2).
 */
function stripTrackQualifiers(venueText) {
  return decodeHtmlEntities(String(venueText || ''))
    .replace(/\(\s*(?:posters?(?:\s+and\s+demos?)?|demos?|short(?:[-\s]+papers?)?|wksp|wkshp|ws|wip|src|findings|companion(?:\s+volume)?|adjunct|technical\s+briefs?|tutorials?|doctoral\s+(?:consortium|symposium)|workshops?)\s*\)/gi, ' ')
    .replace(/\b(?:posters?(?:\s+(?:session|abstract|track|and\s+demos?))?|demos?|demonstrations?|short(?:[-\s]+(?:papers?|tracks?|articles?|notes?))|technical\s+briefs?|summar(?:y|ies)|extended\s+abstracts?|companion(?:\s+volume)?|adjunct|addendum|findings|doctoral\s+(?:consortium|symposium)|phd\s+forum|student\s+research\s+competition|tutorials?|panel|keynotes?|editorial|preface|foreword|erratum|corrigendum|retraction|co-?located(?:\s+conferences?)?|colocated(?:\s+conferences?)?|satellite(?:\s+events?)?|workshops?|wkshps?|wksps?|work[-\s]+in[-\s]+progress|wip)\b/gi, ' ')
    .replace(/\s*[-–—:,./]+\s*$/g, '')
    .replace(/^\s*[-–—:,./]+\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Positively verify that a DBLP `booktitle` or venue string belongs to `venue`
 * (hardened against Astra Round 1 P0-1 & Round 2 P1-6).
 */
function verifyDblpBooktitleForVenue(venue, venueText) {
  if (!venueText || venueText.trim().length < 2) return false;
  if (hasPublisherConflict(venueText, venue)) return false;

  const normInput = stripVenueEnvelope(venueText);
  const rawNames = [venue.fullName, ...(venue.aliases || [])];
  const venueNames = rawNames.map(normalizeVenueName);
  const venueEnvNames = rawNames.map(stripVenueEnvelope);

  // 1. Exact fullName / alias match
  if (venueNames.includes(normInput) || venueEnvNames.includes(normInput)) return true;

  // 2. Exact bare/publisher abbreviation match (e.g. "SIGCOMM", "INFOCOM", "IEEE INFOCOM 2025", "HotNets")
  if (venue.abbr && isBareOrPublisherAbbr(venueText, venue.abbr)) return true;

  // 3. DBLP series slug match (e.g. "conf/sigcomm" -> "sigcomm", "conf/nips" -> "neurips"/"nips")
  for (const dk of venue.dblpKeys || []) {
    const slug = dk.split('/')[1] || '';
    if (slug.length >= 3 && isBareOrPublisherAbbr(venueText, slug)) return true;
  }

  // 4. Parenthetical/inline abbr + consistent words (zero unexplained foreign words!)
  if (venue.abbr) {
    const esc = venue.abbr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hasAbbrToken = new RegExp(`(?:^|[^A-Za-z0-9])${esc}(?:[^A-Za-z0-9]|$)`, 'i').test(venueText);
    if (hasAbbrToken) {
      const allowed = new Set(venueNames.flatMap(meaningfulTokens));
      allowed.add(venue.abbr.toLowerCase());
      for (const dk of venue.dblpKeys || []) {
        const slug = (dk.split('/')[1] || '').toLowerCase();
        if (slug.length >= 3) allowed.add(slug);
      }
      const inputTokens = meaningfulTokens(normInput);
      const unexplained = inputTokens.filter((t) => !allowed.has(t));
      if (unexplained.length === 0) return true;
    }
  }

  // 5. High token overlap against venue's own fullName with zero unexplained extra substantive words
  // P1-6 FIX: Require >= 60% coverage (blocks "Intelligent Systems" -> ISMB [2/4=50%]) AND
  // for conference venues require explicit conference keyword (blocks Elsevier journal "Computer Communications" -> INFOCOM!)
  const inputTokens = meaningfulTokens(normInput);
  if (inputTokens.length >= 2) {
    if (venue.type === 'conference' && !hasConferenceKeyword(venueText)) {
      return false;
    }
    for (const vn of venueNames) {
      const vt = meaningfulTokens(vn);
      if (vt.length === 0) continue;
      const vtSet = new Set(vt);
      const unexplained = inputTokens.filter((t) => !vtSet.has(t));
      if (unexplained.length > 0) continue;
      const matched = inputTokens.filter((t) => vtSet.has(t));
      const ratio = matched.length / vt.length;
      if (matched.length >= Math.min(3, vt.length) && ratio >= 0.6) {
        return true;
      }
      if (vt.length <= 2 && matched.length === vt.length && venue.type === 'conference' && hasConferenceKeyword(venueText)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Strictly verify multi-sentence IEEE/ACM proceedings titles (Astra P0-2):
 * e.g. "Proceedings IEEE INFOCOM 2000. Conference on Computer Communications. Nineteenth Annual Joint Conference..."
 * or truncated Google Scholar "... IEEE INFOCOM 2000. conference on computer ...".
 * REJECTS any conflicting publisher, missing Proceedings lead (when untruncated), or unexplained words!
 */
function verifyProceedingsLeadForVenue(venue, venueText, tok, truncated) {
  if (venue.type !== 'conference') return false;
  if (/\b(?:transactions|journal|letters|magazine|review|surveys)\b/i.test(venueText)) return false;
  if (hasPublisherConflict(venueText, venue)) return false;

  // Strip bibliographic catalog/ISBN/ISSN parentheticals BEFORE splitting on ". " (fixes "(Cat. No.00CH37064)")
  const preCleaned = decodeHtmlEntities(venueText)
    .replace(/\((?:cat\.?\s*no\.?|isbn|issn)[^)]*\)/gi, ' ')
    .replace(/\b(?:cat\.?\s*no\.?|isbn|issn)\s*[a-z0-9.\-]+/gi, ' ')
    .trim();

  const segments = preCleaned
    .split(/(?:\.\s+|\s+[-–—]\s+)/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length < 2) return false;

  const seg0 = segments[0].replace(/^[\s.,…]+/, '').trim();
  const escTok = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  if (!truncated) {
    // Untruncated lead MUST explicitly start with Proceedings/Proc. + optional Publisher + Acronym (+ optional year)
    const leadRe = new RegExp(
      `^(?:in\\s+)?(?:proc\\.?|proceedings)(?:\\s+of)?(?:\\s+the)?\\s+(?:(?:IEEE\\/ACM|IEEE|ACM|USENIX|IFIP|SIAM)\\s+)?${escTok}(?:\\s+(?:19[7-9]\\d|20[0-3]\\d))?$`,
      'i'
    );
    if (!leadRe.test(seg0)) return false;
  } else {
    // Truncated Scholar snippet may omit leading "Proceedings", e.g. "... IEEE INFOCOM 2000"
    const truncLeadRe = new RegExp(
      `^(?:(?:in\\s+)?(?:proc\\.?|proceedings)(?:\\s+of)?(?:\\s+the)?\\s+)?(?:IEEE\\/ACM|IEEE|ACM|USENIX|IFIP|SIAM)\\s+${escTok}(?:\\s+(?:19[7-9]\\d|20[0-3]\\d))?$`,
      'i'
    );
    if (!truncLeadRe.test(seg0)) return false;
  }

  const venueNames = [venue.fullName, ...(venue.aliases || [])].map(normalizeVenueName);
  const allowedVenueTokens = new Set(venueNames.flatMap(meaningfulTokens));
  if (venue.abbr) allowedVenueTokens.add(venue.abbr.toLowerCase());

  // Segment 1 MUST positively match this venue's own fullName tokens (zero unexplained foreign words!)
  const seg1Clean = segments[1].replace(/\((?:cat\.?\s*no\.?|isbn|issn)[^)]*\)/gi, ' ').trim();
  const seg1Norm = normalizeVenueName(seg1Clean);
  const seg1Tokens = meaningfulTokens(seg1Norm);
  if (seg1Tokens.length === 0) return false;

  const seg1Unexplained = seg1Tokens.filter((t) => !allowedVenueTokens.has(t));
  if (seg1Unexplained.length > 0) return false;

  if (!truncated) {
    if (!hasConferenceKeyword(seg1Clean)) return false;
    // Must match at least min(2, vt.length) tokens from one of the venue's own names
    const coversVenue = venueNames.some((vn) => {
      const vt = meaningfulTokens(vn);
      if (vt.length === 0) return false;
      const vtSet = new Set(vt);
      const hit = seg1Tokens.filter((t) => vtSet.has(t)).length;
      return hit >= Math.min(2, vt.length);
    });
    if (!coversVenue) return false;
  }

  // Segment 2+ (optional IEEE/ACM edition/society subtitle & catalog number):
  // zero unexplained foreign words allowed!
  for (let i = 2; i < segments.length; i++) {
    const cleaned = segments[i]
      .replace(/\((?:cat\.?\s*no\.?|isbn|issn)[^)]*\)/gi, ' ')
      .replace(/\b(?:cat\.?\s*no\.?|isbn|issn)\s*[a-z0-9\-]+/gi, ' ')
      .trim();
    const tokens = meaningfulTokens(normalizeVenueName(cleaned));
    for (const t of tokens) {
      if (!allowedVenueTokens.has(t) && !PROCEEDINGS_SUBTITLE_WORDS.has(t)) {
        return false;
      }
    }
  }

  return true;
}

export class CCFMatcher {
  constructor(dataset, options = {}) {
    this.meta = dataset?.meta || {};
    this.venues = Array.isArray(dataset?.venues) ? dataset.venues : [];
    this.byDblpKey = new Map();
    this.byFullName = new Map();
    this.byAbbr = new Map();
    this.fullNameEntries = [];
    this.externalJournalNames = new Set(BUILT_IN_JOURNAL_ABBR_COLLISIONS);
    if (options.externalJournalNames) {
      this.setExternalJournalNames(options.externalJournalNames);
    }
    this._buildIndexes();
  }

  setExternalJournalNames(nameIterable) {
    if (!nameIterable) return;
    for (const name of nameIterable) {
      if (typeof name === 'string' && name) {
        this.externalJournalNames.add(name.toLowerCase());
      }
    }
  }

  _addToMap(map, key, venue) {
    if (!key) return;
    const arr = map.get(key);
    if (arr) {
      if (!arr.some((x) => x.id === venue.id)) arr.push(venue);
    } else {
      map.set(key, [venue]);
    }
  }

  _buildIndexes() {
    for (const v of this.venues) {
      for (const dk of v.dblpKeys || []) {
        this._addToMap(this.byDblpKey, dk.toLowerCase().replace(/^\/+|\/+$/g, ''), v);
      }
      const names = [v.fullName, ...(v.aliases || [])];
      for (const n of names) {
        const nk = normalizeVenueName(n);
        if (nk && nk.length >= 4) {
          this._addToMap(this.byFullName, nk, v);
          this.fullNameEntries.push({ norm: nk, venue: v });
        }
      }
      if (v.abbr) {
        this._addToMap(this.byAbbr, v.abbr.toUpperCase(), v);
      }
    }

    // Verified alternate official names (every target MUST exist in this.venues)
    const EXTRA_FULL_ALIASES = [
      ['ieee acm transactions on networking', 'journals/ton'],
      ['ieee transactions on networking', 'journals/ton'],
      ['ieee conference on computer communications', 'conf/infocom'],
      ['ieee international conference on computer communications', 'conf/infocom'],
      ['ieee infocom', 'conf/infocom'],
      ['acm sigcomm conference', 'conf/sigcomm'],
      ['acm sigcomm', 'conf/sigcomm'],
      ['usenix symposium on networked systems design and implementation', 'conf/nsdi'],
      ['advances in neural information processing systems', 'conf/nips'],
      ['ieee cvf conference on computer vision and pattern recognition', 'conf/cvpr'],
      ['ieee cvf international conference on computer vision', 'conf/iccv'],
      ['ieee symposium on security and privacy', 'conf/sp'],
      ['usenix security symposium', 'conf/uss'],
      ['usenix annual technical conference', 'conf/usenix'],
      ['acm conference on computer and communications security', 'conf/ccs'],
      ['network and distributed system security symposium', 'conf/ndss'],
      ['acm symposium on operating systems principles', 'conf/sosp'],
      ['usenix symposium on operating systems design and implementation', 'conf/osdi'],
      ['acm sigplan symposium on operating systems principles', 'conf/sosp'],
      ['acm transactions on computer systems', 'journals/tocs'],
    ];
    for (const [aliasNorm, targetId] of EXTRA_FULL_ALIASES) {
      const target = this.venues.find((v) => v.id === targetId || (v.dblpKeys || []).includes(targetId));
      if (!target) {
        throw new Error(`CCFMatcher alias points to missing venue: ${targetId}`);
      }
      this._addToMap(this.byFullName, aliasNorm, target);
      this.fullNameEntries.push({ norm: aliasNorm, venue: target });
    }

    const EXTRA_ABBR_ALIASES = [
      ['NIPS', 'conf/nips'],
      ['S&P', 'conf/sp'],
      ['OAKLAND', 'conf/sp'],
      ['USENIX SECURITY', 'conf/uss'],
      ['PVLDB', 'conf/vldb'],
    ];
    for (const [abbr, targetKey] of EXTRA_ABBR_ALIASES) {
      const target = this.venues.find((v) => (v.dblpKeys || []).includes(targetKey));
      if (!target) {
        throw new Error(`CCFMatcher abbr alias points to missing venue: ${targetKey}`);
      }
      this._addToMap(this.byAbbr, abbr, target);
    }
  }

  /**
   * P0-1 FIX: Check whether `venueText` is the exact full title of a real non-CCF SCI journal
   * (e.g. `IEEE Micro`, `AI`, `HEALTH`, `SPIN`, `IoT`) that merely collides with a CCF acronym.
   */
  _isCollidingRealJournal(venueText, ccfVenue) {
    const nk = normalizeJournalTitle(venueText);
    if (!nk || !this.externalJournalNames.has(nk)) return false;
    // Allow ONLY if `nk` is literally an exact CCF fullName/alias for THIS venue (e.g. "Bioinformatics", "Artificial Intelligence")
    const fullHits = this.byFullName.get(nk);
    if (fullHits && fullHits.some((v) => v.id === ccfVenue.id)) return false;
    return true;
  }

  _venueMatchesExplicitType(venue, explicitType, dblpSeries = '', venueText = '') {
    if (!explicitType) return true;
    if (venue.type === explicitType) return true;
    // P1-6 FIX: PVLDB (`journals/pvldb` / `Proc. VLDB Endow.`) is published as a journal carrier for VLDB (CCF-A)
    if (
      explicitType === 'journal' &&
      Array.isArray(venue.acceptedTypes) &&
      venue.acceptedTypes.includes('journal') &&
      (dblpSeries === 'journals/pvldb' || /\bpvldb\b|vldb\s+endow/i.test(venueText || ''))
    ) {
      return true;
    }
    return false;
  }

  /**
   * Filter by explicit expectedType FIRST (even for single candidates — closing P0-2!),
   * then disambiguate remaining candidates by venueText.
   */
  _filterAndDisambiguate(candidates, venueText, explicitType, inferredType, dblpSeries = '') {
    const unique = dedupeVenues(candidates);
    if (unique.length === 0) return { list: [], typeConflict: false };

    // 1. Strict explicit type enforcement (e.g. IEEE journal vs conf, DBLP article vs inproceedings)
    if (explicitType) {
      const typed = unique.filter((v) => this._venueMatchesExplicitType(v, explicitType, dblpSeries, venueText));
      if (typed.length === 0) {
        return { list: [], typeConflict: true, rejected: unique };
      }
      if (typed.length === 1) return { list: typed, typeConflict: false };
      return this._disambiguateByName(typed, venueText);
    }

    // 2. Soft inferred type from venue text when multiple candidates exist
    if (unique.length > 1 && inferredType) {
      const typed = unique.filter((v) => this._venueMatchesExplicitType(v, inferredType, dblpSeries, venueText));
      if (typed.length === 1) return { list: typed, typeConflict: false };
      if (typed.length > 1) return this._disambiguateByName(typed, venueText);
    }

    return this._disambiguateByName(unique, venueText);
  }

  _disambiguateByName(list, venueText) {
    if (list.length <= 1) return { list, typeConflict: false };
    const raw = decodeHtmlEntities(venueText || '');

    // P1-6 FIX: On shared series like `journals/bioinformatics` (Bioinformatics vs ISMB) or
    // `conf/uss` (USENIX Security vs HotSec), check explicit PARENTHETICAL sibling acronym FIRST
    // (so "Bioinformatics (ISMB)" unambiguously selects ISMB!), then general distinct acronym.
    const parenMatches = [...raw.matchAll(/\(([^()]{2,24})\)/g)].map((m) => m[1].trim().toUpperCase());
    if (parenMatches.length > 0) {
      const parenAbbrHits = list.filter(
        (v) => v.abbr && v.abbr.length >= 3 && parenMatches.includes(v.abbr.toUpperCase())
      );
      if (parenAbbrHits.length === 1) {
        return { list: parenAbbrHits, typeConflict: false };
      }
    }

    const distinctAbbrHits = list.filter((v) => {
      if (!v.abbr || v.abbr.length < 3) return false;
      const esc = v.abbr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|[^A-Za-z0-9])${esc}(?:[^A-Za-z0-9]|$)`, 'i').test(raw);
    });
    if (distinctAbbrHits.length === 1) {
      return { list: distinctAbbrHits, typeConflict: false };
    }

    const normInput = stripVenueEnvelope(raw);
    if (normInput) {
      const exactHits = list.filter((v) =>
        [v.fullName, ...(v.aliases || [])].map(normalizeVenueName).includes(normInput)
      );
      if (exactHits.length === 1) return { list: exactHits, typeConflict: false };

      const abbrHits = list.filter((v) => v.abbr && isBareOrPublisherAbbr(raw, v.abbr));
      if (abbrHits.length === 1) return { list: abbrHits, typeConflict: false };
    }
    return { list, typeConflict: false };
  }

  _buildNonMainResult(venue, trackFlags, source) {
    const label = `${venue.abbr || venue.fullName} · ${trackFlags.labels.join('/')}`;
    return {
      status: 'probable',
      rank: null,
      candidateRank: venue.rank,
      nonMainTrack: true,
      trackVerified: true,
      trackLabels: trackFlags.labels,
      venue: summarizeCandidate(venue),
      candidates: [summarizeCandidate(venue)],
      displayLabel: `${label} (非主会)`,
      reason: `命中系列 ${venue.abbr || venue.fullName} (CCF-${venue.rank})，但检测到非主会标识 (${trackFlags.labels.join(', ')})，按 CCF 第七版规范不归入主会评级`,
      matchSource: source,
    };
  }

  _buildVenueResult(
    venue,
    { status, reason, source, displayLabel = null, truncated = false, trackVerified = true }
  ) {
    // Unified final P0-3 truncation gate: NO path may return `confirmed` when truncated!
    const finalStatus = truncated && status === 'confirmed' ? 'probable' : status;
    const finalReason =
      truncated && status === 'confirmed'
        ? `${reason}（但原始出处存在省略号截断，为防 Workshop/Poster 误标统一降级为待核实）`
        : reason;
    return {
      status: finalStatus,
      rank: finalStatus === 'confirmed' ? venue.rank : null,
      candidateRank: venue.rank,
      nonMainTrack: false,
      trackVerified: Boolean(trackVerified),
      trackLabels: [],
      venue: summarizeCandidate(venue),
      candidates: [summarizeCandidate(venue)],
      displayLabel:
        displayLabel ||
        (finalStatus === 'confirmed'
          ? `CCF-${venue.rank}`
          : truncated
            ? `疑似 CCF-${venue.rank} (截断)`
            : `疑似 CCF-${venue.rank} (${venue.abbr || '待核实'})`),
      reason: finalReason,
      matchSource: source,
    };
  }

  _buildAmbiguousResult(candidates, token, source, customReason = '', customLabel = '') {
    const sorted = [...candidates].sort(
      (a, b) => (RANK_ORDER[a.rank] || 9) - (RANK_ORDER[b.rank] || 9)
    );
    const rankSet = [...new Set(sorted.map((c) => c.rank))].join('/');
    return {
      status: 'ambiguous',
      rank: null,
      candidateRank: null,
      nonMainTrack: false,
      trackVerified: false,
      trackLabels: [],
      venue: null,
      candidates: sorted.map(summarizeCandidate),
      displayLabel: customLabel || `多义待核 (${token}: ${rankSet})`,
      reason:
        customReason ||
        `${source === 'full-name' ? '出处' : '简称'} "${token}" 对应多个不同 CCF 刊物/会议（${sorted.map((c) => `${c.fullName} [${c.type === 'journal' ? '期刊' : '会议'} · ${c.rank}]`).join('；')}），当前上下文不足以消歧`,
      matchSource: source,
    };
  }

  _buildUnknownResult(reason = '未命中 CCF 2026 目录') {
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
      reason,
      matchSource: 'none',
    };
  }

  /**
   * Match a single paper's venue metadata (ONLY venue fields — never paper title/abstract).
   * @param {{ dblpKey?: string, booktitle?: string, venue?: string, journal?: string, issns?: string[], pubType?: string, expectedType?: string, truncated?: boolean, dblpTrackChecked?: boolean }} input
   */
  matchVenue(input = {}) {
    // Reject explicit non-journal/non-conference expectedType (e.g. 'unsupported', 'book', 'patent')
    if (input.expectedType && input.expectedType !== 'journal' && input.expectedType !== 'conference') {
      return this._buildUnknownResult(`非期刊/会议作品类型 (${input.expectedType})`);
    }

    const rawVenueText = decodeHtmlEntities((input.booktitle || input.journal || input.venue || '').trim());
    const venueText = rawVenueText.trim();
    const dblpSeries = extractDblpSeriesKey(input.dblpKey || '');
    const inputIssns = Array.isArray(input.issns) ? input.issns : [];
    const truncated = Boolean(input.truncated) || isTruncatedText(venueText);
    const trackFlags = detectNonMainTrack(venueText, input.pubType || '');
    const explicitType =
      input.expectedType === 'journal' || input.expectedType === 'conference' ? input.expectedType : '';
    const inferredType = inferExpectedType(venueText, explicitType);

    // P0-2 FIX: Technical reports, book chapters, books of abstracts, and book reviews are NEVER CCF venue papers!
    if (trackFlags.keys.some((k) => HARD_NON_VENUE_KEYS.has(k))) {
      return this._buildUnknownResult(`出处包含非期刊/非会议出版物标识 (${trackFlags.labels.join(', ')})`);
    }

    // === Stage 1: DBLP series key match (with POSITIVE booktitle verification!) ===
    if (dblpSeries && this.byDblpKey.has(dblpSeries)) {
      const rawCands = this.byDblpKey.get(dblpSeries);
      const { list: cands, typeConflict } = this._filterAndDisambiguate(
        rawCands,
        venueText,
        explicitType,
        inferredType,
        dblpSeries
      );
      if (typeConflict) {
        return this._buildUnknownResult(`DBLP 系列键 ${dblpSeries} 与显式文献类型 (${explicitType}) 冲突`);
      }
      if (cands.length > 1) {
        const verifiedCands = cands.filter((v) => verifyDblpBooktitleForVenue(v, venueText));
        if (verifiedCands.length === 1) {
          const v = verifiedCands[0];
          if (hasVenueIssnConflict(inputIssns, v)) {
            return this._buildUnknownResult(`ISSN 与 ${v.fullName} 不匹配`);
          }
          if (trackFlags.nonMain && !isWorkshopExemptForVenue(v, venueText, trackFlags)) {
            return this._buildNonMainResult(v, trackFlags, 'dblp-shared-series');
          }
          const bareSeriesHit =
            v.type === 'conference' && !input.dblpTrackChecked && Boolean(v.abbr) && isBareOrPublisherAbbr(venueText, v.abbr);
          return this._buildVenueResult(v, {
            status: 'confirmed',
            reason: bareSeriesHit
              ? `共享 DBLP 系列 ${dblpSeries} 消歧为 ${v.fullName}（列表未标明长文/短文分组，是否为主会正式长文请结合原页核验）`
              : `共享 DBLP 系列 ${dblpSeries} 经出处 "${venueText}" 精确消歧为 ${v.fullName}`,
            source: 'dblp-shared-disambiguated',
            truncated,
            trackVerified: !bareSeriesHit,
          });
        }
        return this._buildAmbiguousResult(cands, dblpSeries, 'dblp-shared-series');
      }

      const venue = cands[0];
      if (hasVenueIssnConflict(inputIssns, venue)) {
        return this._buildUnknownResult(`ISSN 与 ${venue.fullName} 不匹配`);
      }
      if (trackFlags.nonMain && !isWorkshopExemptForVenue(venue, venueText, trackFlags)) {
        return this._buildNonMainResult(venue, trackFlags, 'dblp-key');
      }

      if (venue.type === 'conference') {
        if (!venueText || venueText.length < 2) {
          return this._buildVenueResult(venue, {
            status: 'probable',
            displayLabel: `${venue.abbr || '会议'}系列 (待核实)`,
            reason: `仅命中 DBLP 系列键 ${dblpSeries}，缺少 booktitle / 论文集名称以核验主会`,
            source: 'dblp-key-no-booktitle',
            truncated,
            trackVerified: false,
          });
        }
        if (!verifyDblpBooktitleForVenue(venue, venueText)) {
          return this._buildVenueResult(venue, {
            status: 'probable',
            displayLabel: `${venue.abbr || '会议'}系列 (出处待核)`,
            reason: `命中 DBLP 系列键 ${dblpSeries}，但出处 "${venueText}" 未通过主会正向核验，降级为待核实`,
            source: 'dblp-key-unverified-booktitle',
            truncated,
            trackVerified: false,
          });
        }
        // P0-7 FIX: Distinguish DBLP bare series list hits (where short papers have no label) from section-verified entries
        const bareSeriesHit =
          !input.dblpTrackChecked &&
          dblpSeries !== 'journals/pvldb' &&
          Boolean(venue.abbr) &&
          isBareOrPublisherAbbr(venueText, venue.abbr);
        return this._buildVenueResult(venue, {
          status: 'confirmed',
          reason: bareSeriesHit
            ? `命中 DBLP CCF-${venue.rank} 会议系列 ${dblpSeries}（列表未标明长文/短文分组，是否为主会正式长文请结合原页核验）`
            : `DBLP 系列键 ${dblpSeries} + 主会出处 "${venueText}" 正向核验通过`,
          source: 'dblp-key+booktitle',
          truncated,
          trackVerified: !bareSeriesHit,
        });
      }

      // Journal via DBLP key
      if (venueText && !verifyDblpBooktitleForVenue(venue, venueText)) {
        return this._buildVenueResult(venue, {
          status: 'probable',
          displayLabel: `${venue.abbr || '期刊'}系列 (出处待核)`,
          reason: `命中 DBLP 期刊系列 ${dblpSeries}，但出处 "${venueText}" 与刊名不完全一致`,
          source: 'dblp-journal-unverified',
          truncated,
          trackVerified: false,
        });
      }
      return this._buildVenueResult(venue, {
        status: 'confirmed',
        reason: `DBLP 期刊系列键 ${dblpSeries} 精确匹配`,
        source: 'dblp-journal-key',
        truncated,
        trackVerified: true,
      });
    }

    if (!venueText) {
      return this._buildUnknownResult('缺少期刊或会议出处信息');
    }

    // === Stage 2: Exact normalized full name / envelope-stripped match (NO promiscuous substring!) ===
    const normExact = normalizeVenueName(venueText);
    const normEnv = stripVenueEnvelope(venueText);
    const fullCandidates =
      this.byFullName.get(normExact) || (normEnv && normEnv !== normExact ? this.byFullName.get(normEnv) : null);

    if (fullCandidates) {
      const { list: cands, typeConflict } = this._filterAndDisambiguate(
        fullCandidates,
        venueText,
        explicitType,
        inferredType,
        dblpSeries
      );
      if (typeConflict) {
        return this._buildUnknownResult(`出处 "${venueText}" 与显式文献类型 (${explicitType}) 冲突`);
      }
      if (cands.length === 1) {
        const venue = cands[0];
        if (hasVenueIssnConflict(inputIssns, venue)) {
          return this._buildUnknownResult(`提供的 ISSN 与 CCF 期刊 ${venue.fullName} 不一致`);
        }
        // P0-5 FIX: Ambiguous full name colliding with another real journal (e.g. JCST China vs Argentina) requires ISSN!
        if (venue.ambiguousFullName && inputIssns.length === 0) {
          return this._buildAmbiguousResult(
            [venue],
            venue.abbr || venue.fullName,
            'full-name',
            `存在同名异 ISSN 期刊 "${venue.fullName}"（中国 SCIE CCF-${venue.rank} [${(venue.issns || []).join('/')}] vs 同名 ESCI 刊），缺少 ISSN 无法直接确认`,
            `同名待核 (${venue.abbr || '缺ISSN'})`
          );
        }
        if (trackFlags.nonMain && !isWorkshopExemptForVenue(venue, venueText, trackFlags)) {
          return this._buildNonMainResult(venue, trackFlags, 'full-name');
        }
        return this._buildVenueResult(venue, {
          status: 'confirmed',
          reason: `出处全称精确匹配 ${venue.fullName}`,
          source: 'full-name',
          truncated,
          trackVerified: true,
        });
      }
      return this._buildAmbiguousResult(cands, venueText.slice(0, 32), 'full-name');
    }

    // === Stage 3: Strict venue-field abbreviation match (alias -> Venue[], zero extra conflicting words) ===
    const abbrTokens = extractVenueAbbrCandidates(venueText);
    for (const tok of abbrTokens) {
      if (!this.byAbbr.has(tok)) continue;
      if (
        (tok.length <= 2 || AMBIGUOUS_SHORT_ABBRS.has(tok)) &&
        !hasPublisherContext(venueText, tok) &&
        !isBareOrPublisherAbbr(venueText, tok)
      ) {
        continue;
      }

      const rawCands = this.byAbbr.get(tok);
      const { list: cands, typeConflict } = this._filterAndDisambiguate(
        rawCands,
        venueText,
        explicitType,
        inferredType,
        dblpSeries
      );
      if (typeConflict) {
        return this._buildUnknownResult(`简称 "${tok}" 与显式文献类型 (${explicitType}) 冲突`);
      }
      if (cands.length > 1) {
        return this._buildAmbiguousResult(cands, tok, 'abbr-collision');
      }

      const venue = cands[0];

      // P0-1 FIX: Block real non-CCF SCI journals colliding with CCF acronyms (`IEEE Micro`, `AI`, `HEALTH`, `SPIN`, `IoT`, etc.)
      if (this._isCollidingRealJournal(venueText, venue)) {
        continue;
      }
      if (hasVenueIssnConflict(inputIssns, venue)) {
        continue;
      }
      if (hasPublisherConflict(venueText, venue)) {
        continue;
      }

      // Guard inferred type conflict (e.g. "ACM SIGCOMM Computer Communication Review" is journal, SIGCOMM is conference!)
      if (!explicitType && inferredType && !this._venueMatchesExplicitType(venue, inferredType, dblpSeries, venueText)) {
        continue;
      }

      // P0-2 FIX: Before returning `nonMainTrack`, verify that stripping track qualifiers leaves a verified identity for THIS venue!
      // Eliminates false association like "Workshop on applied analytics (INFOCOM)" -> INFOCOM.
      if (trackFlags.nonMain && !isWorkshopExemptForVenue(venue, venueText, trackFlags)) {
        const stripped = stripTrackQualifiers(venueText);
        if (
          stripped &&
          (verifyDblpBooktitleForVenue(venue, stripped) ||
            isBareOrPublisherAbbr(stripped, tok) ||
            verifyProceedingsLeadForVenue(venue, stripped, tok, truncated))
        ) {
          return this._buildNonMainResult(venue, trackFlags, 'abbr');
        }
        continue;
      }

      // Verify surrounding venue string belongs to this venue (no foreign journal/conference words!)
      if (verifyDblpBooktitleForVenue(venue, venueText)) {
        return this._buildVenueResult(venue, {
          status: 'confirmed',
          reason: `出处简称 "${tok}" 与 ${venue.fullName} 一致`,
          source: 'abbr-confirmed',
          truncated,
          trackVerified: true,
        });
      }
      if (isBareOrPublisherAbbr(venueText, tok)) {
        return this._buildVenueResult(venue, {
          status: 'confirmed',
          reason: `出处简称 "${tok}" 精确匹配 ${venue.fullName}`,
          source: 'abbr-bare',
          truncated,
          trackVerified: true,
        });
      }
      // P0-2 FIX: Strict multi-sentence proceedings lead verification (requires matching Proceedings + Publisher + Acronym + verified fullName remainder!)
      if (verifyProceedingsLeadForVenue(venue, venueText, tok, truncated)) {
        return this._buildVenueResult(venue, {
          status: 'confirmed',
          reason: `会议论文集首段与全称核验通过 (${venue.fullName})`,
          source: 'abbr-proceedings-lead',
          truncated,
          trackVerified: !truncated,
        });
      }
    }

    // === Stage 4: Truncated full-name prefix match (strictly capped at `probable`, rank: null) ===
    if (truncated && normExact && normExact.length >= 18) {
      const prefixMatches = [];
      for (const entry of this.fullNameEntries) {
        if (entry.norm.startsWith(normExact)) {
          prefixMatches.push(entry.venue);
        }
      }
      const { list: uniquePrefix } = this._filterAndDisambiguate(
        prefixMatches,
        venueText,
        explicitType,
        inferredType,
        dblpSeries
      );
      if (uniquePrefix.length === 1) {
        const venue = uniquePrefix[0];
        if (trackFlags.nonMain && !isWorkshopExemptForVenue(venue, venueText, trackFlags)) {
          return this._buildNonMainResult(venue, trackFlags, 'truncated-prefix');
        }
        return this._buildVenueResult(venue, {
          status: 'probable',
          displayLabel: `疑似 CCF-${venue.rank} (截断)`,
          reason: `截断前缀 "${venueText}" 唯一前缀匹配 ${venue.fullName}，仍需核实完整出处`,
          source: 'truncated-prefix',
          truncated: true,
          trackVerified: false,
        });
      }
    }

    return this._buildUnknownResult();
  }
}
