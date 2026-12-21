/**
 * Venue text normalization, balanced DOI parsing, HTML entity decoding & non-main-track detection.
 * Pure ES module — runs in both MV3 Service Worker and Node.js tests.
 *
 * Hardened against Astra Round 1 & Round 2 findings (P0-1, P0-2, P0-3, P1-1, P1-4, P2-3, P2-4):
 * - Expands non-main-track rules to catch Short-Paper, (Short), WKSP, WiP, SRC, Book Chapter,
 *   Book of Abstracts, Technical Report, Colocated Conferences, Findings, Technical Brief, Summary.
 * - Never blindly strips non-acronym parentheticals like `(Book Chapter)`, `(Workshop)`, `(Short)`, `(ISMB)`.
 * - Shared `hasNonJournalQualifier()` blocks non-journal qualifiers across SCI / Warning / CN matchers.
 * - Shared balanced-parenthesis `normalizeDoi()` preserves valid DOIs like `10.1234/abc(2025)`.
 * - Controlled `decodeHtmlEntities()` decodes `&amp;`, `&#38;`, `&quot;`, `&apos;`, `&nbsp;`, dashes.
 */

export const NON_MAIN_TRACK_RULES = [
  { key: 'poster', label: 'Poster', re: /\bposters?(?:\s+(?:session|abstract|track|and\s+demos?))?\b/i },
  { key: 'demo', label: 'Demo', re: /\b(?:demos?|demonstrations?)(?:\s+(?:session|track))?\b/i },
  {
    key: 'short',
    label: 'Short',
    re: /\bshort(?:[-\s]+(?:papers?|tracks?|articles?|communications?|notes?|contributions?))\b|\(\s*short(?:\s+papers?)?\s*\)/i,
  },
  { key: 'technical_brief', label: 'Technical Brief', re: /\btechnical\s+briefs?\b/i },
  { key: 'technical_report', label: 'Tech Report', re: /\b(?:technical\s+reports?|tech\.?\s+rep\.?)\b/i },
  {
    key: 'book_content',
    label: 'Book/Abstracts',
    re: /\b(?:book\s+chapters?|book\s+of\s+abstracts?|book\s+reviews?)\b/i,
  },
  { key: 'wip', label: 'WiP', re: /\b(?:work[-\s]+in[-\s]+progress|wip)\b/i },
  { key: 'summary', label: 'Summary', re: /\bsummar(?:y|ies)\b/i },
  { key: 'extended_abstract', label: 'Ext. Abstract', re: /\bextended\s+abstracts?\b/i },
  { key: 'companion', label: 'Companion', re: /\b(?:companion|adjunct|addendum)\b/i },
  { key: 'findings', label: 'Findings', re: /\bfindings\b/i },
  {
    key: 'doctoral',
    label: 'Doctoral/SRC',
    re: /\b(?:doctoral\s+(?:consortium|symposium)|phd\s+forum|student\s+research\s+competition)\b|\(\s*src\s*\)/i,
  },
  { key: 'tutorial', label: 'Tutorial', re: /\btutorials?\b/i },
  { key: 'panel', label: 'Panel/Keynote', re: /\b(?:panel|keynotes?)\b/i },
  { key: 'editorial', label: 'Editorial', re: /\b(?:editorial|preface|foreword|erratum|corrigendum|retraction|guest\s+editorial)\b/i },
  { key: 'satellite', label: 'Satellite', re: /\b(?:co-?located|colocated|satellite(?:\s+events?)?)\b/i },
  { key: 'workshop', label: 'Workshop', re: /\b(?:workshops?|wkshps?|wksps?)\b|\(\s*(?:wksp|wkshp|ws)\s*\)/i },
];

export const AMBIGUOUS_SHORT_ABBRS = new Set([
  'AI', 'CC', 'DC', 'FC', 'IC', 'IS', 'JC', 'JS', 'LO', 'MM',
  'RE', 'SC', 'SE', 'SP', 'TC', 'TI', 'TO', 'UI', 'VR',
]);

// Parenthetical tokens that carry semantic meaning and MUST NEVER be stripped by normalizeVenueName()
const NON_STRIPPABLE_PARENS = new Set([
  'SHORT', 'WIP', 'WKSP', 'WKSHP', 'WS', 'SRC', 'POSTER', 'POSTERS', 'DEMO', 'DEMOS',
  'FINDINGS', 'COMPANION', 'ADJUNCT', 'TUTORIAL', 'TUTORIALS', 'KEYNOTE', 'PANEL',
  'ISMB', 'HOTSEC', 'BOOK', 'CHAPTER', 'REVIEW', 'CONFERENCE', 'WORKSHOP', 'PROCEEDINGS',
  'SYMPOSIUM', 'ENGLISH', 'CHINESE', 'ABSTRACT', 'ABSTRACTS', 'SUPPLEMENT',
]);

const HTML_ENTITIES = {
  amp: '&',
  nbsp: ' ',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  ndash: '-',
  mdash: '-',
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
};

/**
 * Controlled text-only HTML entity decoder (P2-3: handles &amp;, &#38;, &#x26;, &quot;, etc.).
 */
export function decodeHtmlEntities(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/&([a-z]+);/gi, (full, name) => {
      const rep = HTML_ENTITIES[name.toLowerCase()];
      return rep !== undefined ? rep : full;
    })
    .replace(/&#(\d{1,6});/g, (full, dec) => {
      const code = Number(dec);
      if (code === 38) return '&';
      if (code === 34) return '"';
      if (code === 39) return "'";
      if (code === 160 || code === 32) return ' ';
      if (code === 8211 || code === 8212) return '-';
      if (code >= 32 && code <= 126) return String.fromCharCode(code);
      return full;
    })
    .replace(/&#x([0-9a-f]{1,5});/gi, (full, hex) => {
      const code = parseInt(hex, 16);
      if (code === 0x26) return '&';
      if (code === 0x22) return '"';
      if (code === 0x27) return "'";
      if (code === 0xa0 || code === 0x20) return ' ';
      if (code === 0x2013 || code === 0x2014) return '-';
      if (code >= 0x20 && code <= 0x7e) return String.fromCharCode(code);
      return full;
    });
}

/**
 * Balanced-parenthesis/bracket DOI extractor & normalizer (P2-4):
 * Keeps legitimate DOIs like `10.1234/abc(2025)` intact while stripping unmatched
 * outer delimiters like `(https://doi.org/10.1234/abc)`.
 */
export function normalizeDoi(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const s = decodeHtmlEntities(raw).trim();
  const m = s.match(/(10\.\d{4,9}\/[^\s"<>#?]+)/i);
  if (!m) return '';
  let doi = m[1];
  while (doi.length > 0) {
    const last = doi[doi.length - 1];
    if (last === '.' || last === ',' || last === ';') {
      doi = doi.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = (doi.match(/\(/g) || []).length;
      const closes = (doi.match(/\)/g) || []).length;
      if (closes > opens) {
        doi = doi.slice(0, -1);
        continue;
      }
    }
    if (last === ']') {
      const opens = (doi.match(/\[/g) || []).length;
      const closes = (doi.match(/\]/g) || []).length;
      if (closes > opens) {
        doi = doi.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return doi.toLowerCase();
}

/**
 * Detect whether a venue/booktitle string contains ANY visual truncation (`…` or `...`).
 */
export function isTruncatedText(text) {
  if (!text) return false;
  return /(?:\u2026|\.{3,})/.test(String(text));
}

/**
 * Detect non-main-track markers (Poster, Demo, Short-Paper, Findings, Technical Brief/Report,
 * Book Chapter/Abstracts, WiP, SRC, Workshop, Satellite/Colocated, etc.).
 */
export function detectNonMainTrack(text, pubType = '') {
  const combined = `${decodeHtmlEntities(text || '')} ${pubType || ''}`.trim();
  if (!combined) {
    return { nonMain: false, onlyWorkshop: false, keys: [], labels: [] };
  }
  const keys = [];
  const labels = [];
  for (const rule of NON_MAIN_TRACK_RULES) {
    if (rule.re.test(combined)) {
      keys.push(rule.key);
      labels.push(rule.label);
    }
  }
  return {
    nonMain: keys.length > 0,
    onlyWorkshop: keys.length === 1 && keys[0] === 'workshop',
    keys,
    labels,
  };
}

/**
 * Detect explicit non-journal qualifiers on raw journal/venue strings BEFORE normalization (P1-1, P1-4).
 * Blocks `Nature (Conference Proceedings)`, `Science (Book Review)`, `IEEE Access (Workshop)`,
 * `Nature 中文版`, `Fuel (Conference)`, `计算机学报（会议论文集）`, etc.
 */
export function hasNonJournalQualifier(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const s = decodeHtmlEntities(raw).trim();
  if (!s) return false;
  // Parenthetical non-journal or edition qualifiers
  if (
    /[（(][^）)]*(?:\b(?:conference|proceedings|workshop|wkshp|wksp|symposium|poster|posters|demo|demos|short|wip|book\s+review|book\s+chapter|book\s+of\s+abstracts|technical\s+report|doctoral|tutorial|companion|findings|supplement|erratum|corrigendum)\b|会议|论文集|专刊|增刊|学位论文|硕士|博士|报纸)/i.test(
      s
    )
  ) {
    return true;
  }
  // Explicit non-journal trailing phrases outside parentheses
  if (
    /\b(?:conference\s+proceedings|book\s+review|book\s+chapter|book\s+of\s+abstracts|technical\s+report|workshops?|wkshps?|wksps?|posters?\s+and\s+demos?|doctoral\s+consortium|extended\s+abstracts?)\b/i.test(
      s
    )
  ) {
    return true;
  }
  // Chinese edition tag appended to an English journal name (e.g. "Nature 中文版")
  if (/[A-Za-z]{3,}[\s\-–—]*(?:中文版|简体中文版|汉化版)\s*$/i.test(s)) {
    return true;
  }
  // Chinese non-journal source suffixes
  if (/(?:会议论文集|论文集|学位论文|博士论文|硕士论文)\s*$/.test(s)) {
    return true;
  }
  return false;
}

/**
 * Normalize a full venue/journal/conference name for exact dictionary lookup.
 * P0-2 FIX: Only strips trailing parenthetical when it is strictly a venue acronym (+ optional year),
 * NEVER stripping semantic parentheticals like `(Book Chapter)`, `(Short)`, `(Workshop)`, `(ISMB)`.
 */
export function normalizeVenueName(raw) {
  if (!raw) return '';
  let s = decodeHtmlEntities(String(raw));
  s = s.replace(/\u2026|\.{3,}/g, ' ');
  s = s.replace(/\([^)]*原[^)]*\)/g, ' ');
  s = s.replace(/&/g, ' and ');
  // Strip bibliographic volume/issue/page tails
  s = s.replace(/\b(?:vol\.?|volume|no\.?|issue|pp\.?|pages?)\s*\d[\d\s\-–—,.]*/gi, ' ');
  // Strip leading "In Proceedings of the 2024 ..." / "Proceedings of the 41st ..."
  s = s.replace(/^\s*(?:in\s+)?(?:proc\.?|proceedings)\s+of\s+(?:the\s+)?/i, '');
  // Strip standalone 4-digit years (1970-2039) and '24/'25 suffixes
  s = s.replace(/\b(?:19[7-9]\d|20[0-3]\d)\b/g, ' ');
  s = s.replace(/['’]\d{2}\b/g, ' ');
  // Strip ordinal conference edition numbers like 1st, 2nd, 3rd, 41st
  s = s.replace(/\b\d+(?:st|nd|rd|th)\b/gi, ' ');
  // Strip trailing parenthetical ONLY if it is a pure acronym (e.g. "(INFOCOM)", "(IEEE S&P)", "(HotNets)")
  s = s.replace(/\(([^()]{2,22})\)\s*$/g, (full, inner) => {
    const cleaned = inner.trim();
    const m = cleaned.match(/^(?:(?:IEEE\/ACM|IEEE|ACM|USENIX|IFIP|SIAM|AAAI|CVF)\s+)?([A-Za-z][A-Za-z0-9+\-&/]{1,14})$/);
    if (!m) return full;
    const tok = m[1];
    if (NON_STRIPPABLE_PARENS.has(tok.toUpperCase())) return full;
    // Must look like an acronym (all-caps or >=2 capitals like HotNets/IWQoS/NeurIPS/APNet)
    if (tok === tok.toUpperCase() || (tok.match(/[A-Z]/g) || []).length >= 2) {
      return ' ';
    }
    return full;
  });
  s = s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^the\s+/, '');
  return s;
}

/**
 * Strip standard bibliographic envelope around a conference/journal name WITHOUT dropping
 * substantive distinguishing words (like "Review", "and Applications", "Letters").
 */
export function stripVenueEnvelope(raw) {
  if (!raw) return '';
  let s = normalizeVenueName(raw);
  // Strip leading "ieee infocom - " style prefix if duplicated with full title e.g. "ieee infocom ieee conference on..."
  s = s.replace(/^(?:ieee|acm|usenix|ifip|siam)\s+[a-z0-9]{2,14}\s+(?=(?:ieee|acm|usenix|international|conference|symposium))/i, '');
  return s.trim();
}

/**
 * Normalize a paper title for cross-site identity deduplication.
 */
export function normalizePaperTitle(raw) {
  if (!raw) return '';
  return decodeHtmlEntities(String(raw))
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract DBLP series key from either a full DBLP key ("conf/sigcomm/ZhongLLDZC24")
 * or a DBLP URL ("https://dblp.org/rec/conf/sigcomm/ZhongLLDZC24" or "/db/journals/ton/").
 */
export function extractDblpSeriesKey(raw) {
  if (!raw) return '';
  const s = String(raw).trim().replace(/\/+$/, '');
  const m = s.match(/(?:^|\/)(?:rec\/|db\/)?((?:conf|journals|series)\/[a-z0-9._-]+)/i);
  return m ? m[1].toLowerCase() : '';
}

/**
 * Extract candidate abbreviation tokens ONLY from a venue/booktitle string.
 * Never call this on paper titles or abstracts.
 */
export function extractVenueAbbrCandidates(venueText) {
  if (!venueText) return [];
  const text = decodeHtmlEntities(String(venueText));
  const out = new Set();

  // 1. Explicit parenthetical acronyms, e.g. "(INFOCOM)", "(SIGCOMM '24)", "(IEEE S&P)"
  const parenRe = /\(([A-Za-z][A-Za-z0-9+\-&/\s]{1,22})\)/g;
  let m;
  while ((m = parenRe.exec(text)) !== null) {
    const inner = m[1].replace(/\b(?:19|20)\d{2}\b/g, '').replace(/['’]\d{2}\b/g, '').trim();
    if (inner.length >= 2 && inner.length <= 20) {
      out.add(inner.toUpperCase());
      const parts = inner.split(/\s+/);
      if (parts.length === 2 && /^(?:IEEE|ACM|USENIX|IFIP|SIAM|AAAI|CVF)$/i.test(parts[0])) {
        out.add(parts[1].toUpperCase());
      }
    }
  }

  // 2. Bare or publisher-prefixed short venue string (e.g. "SIGCOMM 2024", "IEEE INFOCOM 2025", "FSE 2024")
  const cleaned = text
    .replace(/\b(?:19[7-9]\d|20[0-3]\d)\b/g, ' ')
    .replace(/['’]\d{2}\b/g, ' ')
    .replace(/\b\d+(?:st|nd|rd|th)\b/gi, ' ')
    .replace(/^\s*(?:in\s+)?(?:proc\.?|proceedings)(?:\s+of)?(?:\s+the)?\s+/i, '')
    .replace(/\b(?:conference|symposium|annual)\s*$/i, '')
    .trim();

  const pubOnly = cleaned.match(/^(?:(?:IEEE\/ACM|IEEE|ACM|USENIX|IFIP|SIAM)\s+)?([A-Za-z][A-Za-z0-9+\-&/]{1,18})$/i);
  if (pubOnly) {
    out.add(pubOnly[1].toUpperCase());
  }

  // 3. Publisher + acronym in proceedings lead (e.g. "Proceedings IEEE INFOCOM 2000. ..." or "... IEEE INFOCOM 2000. ...")
  const pubTokenRe = /(?:^|[\s.,…])(?:IEEE\/ACM|IEEE|ACM|USENIX|IFIP|SIAM)\s+([A-Za-z][A-Za-z0-9+\-&]{2,16})\b/gi;
  while ((m = pubTokenRe.exec(text)) !== null) {
    const tok = m[1];
    if (
      !/^(?:transactions|conference|journal|symposium|workshop|proceedings|letters|magazine|international|annual|press|computing|computer|communications)$/i.test(
        tok
      ) &&
      (tok === tok.toUpperCase() || (tok.match(/[A-Z]/g) || []).length >= 2)
    ) {
      out.add(tok.toUpperCase());
    }
  }

  return Array.from(out);
}
