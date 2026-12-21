/**
 * CCF 计算领域高质量科技期刊分级目录 (2025, 68 journals: T1=19, T2=22, T3=27) matcher.
 *
 * Hardened against Astra Round 2 findings (P0-4, P0-5, P1-4, P1-5):
 * - Enforces strict `expectedType` guard (`''` or `'journal'` ONLY — rejects conference/book/dissertation/newspaper).
 * - Preserves `（英文版）`/`（英文）` vs `（中文版）` qualifiers BEFORE normalization so
 *   `中兴通讯技术（英文版）` resolves to English T2 (`ZTE Communications`), NEVER Chinese T3!
 * - Routes pure-ASCII English journal names (e.g. `ZTE Communications` on CNKI) to `byEn` regardless of `langHint`.
 * - Enforces ISSN disambiguation on colliding English names like `Journal of Computer Science and Technology`
 *   (China SCIE `1000-9000` T1 vs Argentine ESCI `1666-6046` non-CCF).
 */

import { decodeHtmlEntities, hasNonJournalQualifier, isTruncatedText } from './normalize.js';
import { areJournalTitlesCompatible, normalizeIssn, normalizeJournalTitle } from './sci-matcher.js';

export function normalizeCnJournalName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return decodeHtmlEntities(raw)
    .trim()
    .replace(/[《》〈〉【】\[\]]/g, '')
    .replace(/[（(]\s*(?:中文版?|英文版?|english(?:\s+edition)?|chinese(?:\s+edition)?)\s*[）)]/gi, '')
    .replace(/[：:·\s]+/g, '')
    .trim();
}

function detectExplicitEditionLang(raw) {
  const s = String(raw || '');
  if (/[（(]\s*(?:英文版?|english(?:\s+edition)?)\s*[）)]/i.test(s)) return 'en';
  if (/[（(]\s*(?:中文版?|chinese(?:\s+edition)?)\s*[）)]/i.test(s)) return 'zh';
  return '';
}

function hasNonJournalCnQualifier(raw) {
  const s = String(raw || '');
  if (/[（(][^）)]*(?:会议|论文集|专刊|增刊|学位|硕士|博士|报纸|conference|proceedings|workshop|poster|demo|short|book)[^）)]*[）)]/i.test(s)) {
    return true;
  }
  if (/(?:会议论文集|论文集|学位论文|博士论文|硕士论文)\s*$/.test(s)) return true;
  return hasNonJournalQualifier(s);
}

export class CnJournalMatcher {
  constructor(dataset) {
    this.meta = dataset?.meta || {};
    this.journals = Array.isArray(dataset?.journals) ? dataset.journals : [];
    this.byZh = new Map(); // normalized Chinese name -> Journal (lang === 'zh')
    this.byZhForEn = new Map(); // normalized Chinese name -> Journal (lang === 'en', e.g. 中兴通讯技术（英文）)
    this.byEn = new Map(); // normalized English name -> Journal (lang === 'en')
    this.byIssn = new Map(); // valid ISSN -> Journal (lang === 'en')
    this._buildIndexes();
  }

  _buildIndexes() {
    for (const j of this.journals) {
      if (j.lang === 'zh' && j.zh) {
        const k = normalizeCnJournalName(j.zh);
        if (k) this.byZh.set(k, j);
      } else if (j.lang === 'en') {
        if (j.zh) {
          const zk = normalizeCnJournalName(j.zh);
          if (zk) this.byZhForEn.set(zk, j);
        }
        const enNames = [j.en, ...(Array.isArray(j.enAliases) ? j.enAliases : [])].filter(Boolean);
        for (const en of enNames) {
          const ek = normalizeJournalTitle(en);
          if (ek) this.byEn.set(ek, j);
        }
        for (const rawIssn of j.issns || []) {
          const issn = normalizeIssn(rawIssn, { requireValidChecksum: true });
          if (issn) this.byIssn.set(issn, j);
        }
      }
    }
  }

  _formatZh(hit) {
    return {
      name: hit.zh,
      tier: hit.tier,
      lang: 'zh',
      edition: this.meta.edition || '2025',
      displayLabel: `CCF高质量 ${hit.tier}`,
      reason: `CCF 计算领域高质量科技期刊分级目录 (${this.meta.edition || '2025'}) 中文刊 ${hit.tier} 类`,
    };
  }

  _formatEn(hit) {
    return {
      name: hit.en,
      zhName: hit.zh,
      issns: hit.issns || [],
      tier: hit.tier,
      lang: 'en',
      edition: this.meta.edition || '2025',
      displayLabel: `CCF高质量 ${hit.tier}`,
      reason: `CCF 计算领域高质量科技期刊分级目录 (${this.meta.edition || '2025'}) 英文刊 ${hit.tier} 类（${hit.zh}）`,
    };
  }

  /**
   * @param {{ journal?: string, venue?: string, issns?: string[], expectedType?: string, nonMainTrack?: boolean, langHint?: 'zh'|'en'|'', truncated?: boolean }} input
   */
  match(input = {}) {
    // P0-4 & P1-4 FIX: Strict expectedType & non-main-track guard
    if (input.expectedType && input.expectedType !== 'journal') return null;
    if (input.nonMainTrack) return null;

    const raw = (input.journal || input.venue || '').trim();
    if (raw && hasNonJournalCnQualifier(raw)) return null;

    const truncated = Boolean(input.truncated) || isTruncatedText(raw);
    const inputIssns = Array.isArray(input.issns)
      ? [...new Set(input.issns.map((x) => normalizeIssn(x, { requireValidChecksum: true })).filter(Boolean))]
      : [];

    // 1. Exact valid-checksum ISSN match (for English-edition CCF 2025 journals, resolving JCST cleanly!)
    if (inputIssns.length > 0) {
      const issnHits = [];
      for (const issn of inputIssns) {
        const hit = this.byIssn.get(issn);
        if (hit && !issnHits.includes(hit)) issnHits.push(hit);
      }
      if (issnHits.length > 1) return null; // conflicting ISSNs
      if (issnHits.length === 1) {
        const hit = issnHits[0];
        if (raw && !truncated) {
          const allEn = [hit.en, ...(hit.enAliases || [])].filter(Boolean);
          const hasCjk = /[\u4e00-\u9fff]/.test(raw);
          if (!hasCjk && allEn.length > 0 && !allEn.some((en) => areJournalTitlesCompatible(raw, en))) {
            return null; // ISSN vs name conflict
          }
        }
        return this._formatEn(hit);
      }
    }

    if (truncated || !raw) return null;

    const explicitEdition = detectExplicitEditionLang(raw);
    const hasCjk = /[\u4e00-\u9fff]/.test(raw);

    // 2. Explicit English edition written in Chinese (e.g. "中兴通讯技术（英文版）" or "中兴通讯技术（英文）")
    if (hasCjk && explicitEdition === 'en') {
      const k = normalizeCnJournalName(raw);
      const hitEnByZh = this.byZhForEn.get(k);
      if (hitEnByZh) {
        if (inputIssns.length > 0 && hitEnByZh.issns?.length && !hitEnByZh.issns.some((i) => inputIssns.includes(i))) {
          return null;
        }
        return this._formatEn(hitEnByZh);
      }
      return null;
    }

    // 3. Chinese journal name (requires CJK characters; pure ASCII names always go to English index!)
    if (hasCjk) {
      // Reject unexpected parenthetical text that wasn't a language tag (e.g. "软件学报（特刊）")
      const withoutLangParen = raw.replace(/[（(]\s*(?:中文版?|chinese(?:\s+edition)?)\s*[）)]/gi, '');
      if (/[（(][^）)]+[）)]/.test(withoutLangParen)) return null;
      const k = normalizeCnJournalName(raw);
      const hit = this.byZh.get(k);
      return hit ? this._formatZh(hit) : null;
    }

    // 4. English journal name
    const ek = normalizeJournalTitle(raw);
    const hitEn = ek ? this.byEn.get(ek) : null;
    if (!hitEn) return null;

    // P0-5 FIX: Verify ISSN compatibility & refuse ambiguous English names without ISSN (JCST)
    if (inputIssns.length > 0 && Array.isArray(hitEn.issns) && hitEn.issns.length > 0) {
      if (!hitEn.issns.some((i) => inputIssns.includes(i))) {
        return null;
      }
    } else if (hitEn.ambiguousEnName) {
      return null;
    }

    return this._formatEn(hitEn);
  }
}
