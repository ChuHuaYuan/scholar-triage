/**
 * Offline arXiv metadata parser (hardened against Astra Round 1 P1-2 & Round 2 P1-7):
 * - Separates formal author-supplied Journal-ref / published DOI from Comments self-claims.
 * - Inspects whole Comments for paper-level withdrawal/retraction/rejection BEFORE accepting any clause,
 *   and rejects negated/conditional/future/submitted-only phrasings ("Not yet accepted", "Never accepted",
 *   "Not published in", "If accepted", "later withdrawn", "This paper was retracted").
 * - Uses honest wording: "已提供出版信息（arXiv Journal-ref）" rather than claiming independent verification.
 */

// Paper-level retraction / withdrawal anywhere in Comments invalidates acceptance self-claims (P1-7)
const GLOBAL_RETRACT_RE = /\b(?:withdrawn|retracted|retraction|desk\s+rejected)\b/i;

// Clause-level negation, conditional, or submission-only phrases (P1-7)
const NEGATIVE_CLAIM_RE =
  /\b(?:not\s+(?:yet\s+|been\s+|previously\s+)?accepted|never\s+(?:been\s+)?accepted|unaccepted|not\s+(?:yet\s+|been\s+)?published|never\s+(?:been\s+)?published|not\s+(?:yet\s+)?appear(?:ed|ing)?|will\s+not\s+appear|won['’]t\s+appear|if\s+accepted|when\s+accepted|upon\s+acceptance|pending\s+acceptance|whether\s+accepted|unless\s+accepted|rejected|withdrawn|retracted|submitted\s+(?:to|for)|under\s+(?:review|submission|consideration)|in\s+review|preprint\s+submitted)\b/i;

const AUTHOR_CLAIM_TRIGGERS = [
  /\b(?:accepted|published|appeared|appearing|to\s+appear|will\s+appear|camera[- ]ready)\s+(?:at|to|in|by|for)?\s*([^.;\n]{2,110})/i,
  /\bin\s+proceedings\s+of\s+([^.;\n]{3,110})/i,
];

const REPO_URL_RE = /https?:\/\/(?:www\.)?(?:github\.com|gitlab\.com)\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/gi;

export function extractCodeUrls(text) {
  if (!text) return [];
  const seen = new Set();
  const out = [];
  let m;
  REPO_URL_RE.lastIndex = 0;
  while ((m = REPO_URL_RE.exec(String(text))) !== null) {
    let repoPath = m[1].replace(/[),.;:!?\]}>]+$/, '').replace(/\.git$/i, '');
    if (/^(?:topics|search|orgs|features|pricing|about|settings|login)\//i.test(repoPath)) continue;
    const host = m[0].toLowerCase().includes('gitlab.com') ? 'https://gitlab.com/' : 'https://github.com/';
    const url = `${host}${repoPath}`;
    const key = url.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(url);
    }
  }
  return out;
}

/**
 * Resolve arXiv item venue & code info purely offline using CCFMatcher.
 */
export function resolveArxivOffline(item, matcher) {
  const codeUrls = extractCodeUrls(`${item.comments || ''}\n${item.abstract || ''}`);

  // 1. Author-supplied Journal-ref takes priority over free-text Comments
  const jref = (item.journalRef || '').trim();
  if (jref) {
    const match = matcher.matchVenue({ venue: jref });
    if (match.status !== 'unknown') {
      return {
        match: {
          ...match,
          arxivSource: 'journal_ref',
          reason: `arXiv Journal-ref 已提供出版信息：${jref}（${match.reason}）`,
        },
        codeUrls,
      };
    }
    return {
      match: {
        ...match,
        status: 'probable',
        rank: null,
        candidateRank: null,
        arxivSource: 'journal_ref',
        displayLabel: '已提供出版信息',
        reason: `arXiv 页面已提供 Journal-ref（${jref}），未命中 CCF 2026 目录`,
      },
      codeUrls,
    };
  }

  // 2. Formal published DOI (distinct from arXiv's own 10.48550/arXiv.* DOI)
  const pubDoi = (item.publishedDoi || '').trim();
  if (pubDoi && !/^10\.48550\/arxiv\./i.test(pubDoi)) {
    return {
      match: {
        status: 'probable',
        rank: null,
        candidateRank: null,
        nonMainTrack: false,
        trackVerified: false,
        trackLabels: [],
        venue: null,
        candidates: [],
        arxivSource: 'published_doi',
        displayLabel: '已关联出版 DOI',
        reason: `arXiv 页面已关联正式出版 DOI (${pubDoi})，当前页面未提供期刊名，未参与 CCF 评级`,
        matchSource: 'arxiv-published-doi',
      },
      codeUrls,
    };
  }

  // 3. Author self-claim in Comments — reject retracted/withdrawn/negated/conditional phrases & ALWAYS cap at `probable`
  const comments = (item.comments || '').trim();
  if (comments) {
    // P1-7 FIX: If the paper was withdrawn/retracted anywhere in Comments, NEVER show an acceptance claim!
    if (GLOBAL_RETRACT_RE.test(comments)) {
      return {
        match: matcher.matchVenue({}),
        codeUrls,
      };
    }

    const clauses = comments.split(/[.;\n]+/).map((s) => s.trim()).filter(Boolean);
    for (const clause of clauses) {
      if (NEGATIVE_CLAIM_RE.test(clause)) continue;
      for (const re of AUTHOR_CLAIM_TRIGGERS) {
        const m = clause.match(re);
        if (!m) continue;
        // Double-check prefix immediately preceding trigger for conditional/negation markers
        const prefix = clause.slice(0, m.index).toLowerCase();
        if (/\b(?:not|never|if|unless|whether|pending|rejected|without)\s+(?:yet\s+|been\s+)?$/i.test(prefix.trim())) {
          continue;
        }
        const phrase = m[1].trim();
        const rawMatch = matcher.matchVenue({ venue: phrase });
        if (rawMatch.status !== 'unknown') {
          const cappedStatus = rawMatch.status === 'confirmed' ? 'probable' : rawMatch.status;
          const venueTag = rawMatch.venue
            ? `${rawMatch.venue.abbr || rawMatch.venue.fullName} (${rawMatch.venue.rank})`
            : rawMatch.displayLabel;
          return {
            match: {
              ...rawMatch,
              status: cappedStatus,
              rank: null,
              arxivSource: 'author_claim',
              displayLabel: rawMatch.nonMainTrack
                ? `作者声明 · ${rawMatch.displayLabel}`
                : `作者声明录用 · ${venueTag}`,
              reason: `来自 arXiv Comments 作者声明（"${phrase}"），非独立出版核验，不进入确定性 CCF 筛选`,
            },
            codeUrls,
          };
        }
      }
    }
  }

  return {
    match: matcher.matchVenue({}),
    codeUrls,
  };
}
