/**
 * Google Scholar site adapter (hardened against Astra Round 1 P0-3/P1-7 & Round 2 P1-2/P2-4):
 * - Preserves interior " - " inside conference names instead of dropping Workshop/Posters suffixes.
 * - Detects `[图书]` / `[BOOK]` / `[专利]` / `[PATENT]` tags and `books.google.com`/`patents.google.com`
 *   BEFORE stripping tags, passing `workType` so books & patents never receive journal/conference ratings
 *   or CrossRef blind enrichment!
 * - Balanced-parenthesis bare DOI extraction.
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  function extractBareDoiLocal(raw) {
    if (NS.AdapterBase?.extractBareDoi) return NS.AdapterBase.extractBareDoi(raw);
    if (!raw || typeof raw !== 'string') return '';
    const m = raw.trim().match(/(10\.\d{4,9}\/[^\s"<>#?&]+)/i);
    if (!m) return '';
    let doi = m[1];
    while (doi.length > 0) {
      const last = doi[doi.length - 1];
      if (last === '.' || last === ',' || last === ';') { doi = doi.slice(0, -1); continue; }
      if (last === ')' && (doi.match(/\)/g) || []).length > (doi.match(/\(/g) || []).length) { doi = doi.slice(0, -1); continue; }
      if (last === ']' && (doi.match(/\]/g) || []).length > (doi.match(/\[/g) || []).length) { doi = doi.slice(0, -1); continue; }
      break;
    }
    return doi;
  }

  function looksLikePublisherTail(seg) {
    const s = String(seg || '').trim();
    if (!s || s.length > 48) return false;
    if (/\b(?:19[7-9]\d|20[0-3]\d)\b/.test(s)) return false;
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s)) return true;
    if (/^(?:IEEE|ACM|Springer|Elsevier|Wiley|Taylor\s*&\s*Francis|Nature|USENIX|SIAM|AAAI|MIT\s+Press|Oxford|Cambridge|MDPI|Frontiers|World\s+Scientific|SAGE|Inderscience)$/i.test(s)) {
      return true;
    }
    return false;
  }

  function extractFirstAuthorSurname(authorSeg) {
    const first = String(authorSeg || '').split(',')[0].replace(/\u2026|\.{3,}/g, '').trim();
    if (!first) return '';
    const tokens = first
      .replace(/\b(?:Jr\.?|Sr\.?|II|III|IV)\s*$/i, '')
      .trim()
      .split(/\s+/)
      .filter((t) => /[A-Za-z\u4e00-\u9fff]{2,}/.test(t));
    return tokens.length > 0 ? tokens[tokens.length - 1] : '';
  }

  function parseScholarMetaLine(text) {
    const raw = String(text || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    if (!raw) return { venue: '', year: null, truncated: false, firstAuthorSurname: '', domainTail: '' };

    const parts = raw.split(/\s+-\s+/);
    const firstAuthorSurname = extractFirstAuthorSurname(parts[0] || '');
    let venuePart = '';
    let domainTail = '';
    if (parts.length >= 2) {
      const tailParts = parts.slice(1);
      if (tailParts.length >= 2 && looksLikePublisherTail(tailParts[tailParts.length - 1])) {
        domainTail = tailParts.pop().trim().toLowerCase();
      } else if (tailParts.length === 1 && looksLikePublisherTail(tailParts[0])) {
        domainTail = tailParts[0].trim().toLowerCase();
      }
      venuePart = tailParts.join(' - ').trim();
    }

    let year = null;
    const yearMatch = (venuePart || raw).match(/\b((?:19[7-9]\d|20[0-3]\d))\b/);
    if (yearMatch) {
      year = Number(yearMatch[1]);
    }

    const truncated = /(?:\u2026|\.{3,})/.test(venuePart);

    if (venuePart) {
      venuePart = venuePart.replace(/,\s*(?:19[7-9]\d|20[0-3]\d)\s*$/, '').trim();
    }
    return { venue: venuePart, year, truncated, firstAuthorSurname, domainTail };
  }

  function parseCitations(card) {
    const links = card.querySelectorAll('.gs_fl a');
    for (const a of links) {
      const t = (a.textContent || '').trim();
      const m = t.match(/(?:Cited by|被引用次数[：:]?)\s*(\d+)/i);
      if (m) return Number(m[1]);
    }
    return null;
  }

  /**
   * P1-2 FIX: Parse Scholar title-prefix work type BEFORE stripping `[图书]` / `[BOOK]` / `[专利]` / `[PATENT]`.
   * Note: `[PDF]`, `[HTML]`, `[DOC]` are file-format markers, NOT non-article types!
   */
  function extractTitleAndWorkType(rtEl, domainTail = '', venue = '') {
    if (!rtEl) return { title: '', workType: '' };
    const tagEls = rtEl.querySelectorAll('.gs_ct1, .gs_ct2, .gs_ctc');
    const tagTexts = Array.from(tagEls, (el) => (el.textContent || '').trim()).join(' ');
    const fullText = (rtEl.textContent || '').replace(/\s+/g, ' ').trim();
    const leadingBrackets = (fullText.match(/^(?:\[[^\]]+\]\s*)+/) || [''])[0];
    const badgeText = `${tagTexts} ${leadingBrackets}`;

    let workType = '';
    if (/\[(?:图书|书|书籍|BOOK|B)\]/i.test(badgeText)) {
      workType = 'book';
    } else if (/\[(?:专利|PATENT)\]/i.test(badgeText)) {
      workType = 'patent';
    } else if (/patents\.google\./i.test(domainTail)) {
      workType = 'patent';
    } else if (
      /books\.google\./i.test(domainTail) &&
      !/\b(?:proceedings|conference|symposium|transactions|journal|letters)\b/i.test(venue || '')
    ) {
      workType = 'book';
    }

    const link = rtEl.querySelector('a');
    const title = link
      ? (link.textContent || '').replace(/\s+/g, ' ').trim()
      : fullText.replace(/^(?:\[[^\]]+\]\s*)+/g, '').trim();

    return { title, workType };
  }

  function extractBareDoi(card) {
    const links = card.querySelectorAll('a[href]');
    for (const a of links) {
      const doi = extractBareDoiLocal(a.href);
      if (doi) return doi;
    }
    return '';
  }

  const adapter = {
    site: 'google-scholar',
    parseScholarMetaLine,
    extractTitleAndWorkType,
    matches() {
      return /^scholar\.google\./i.test(location.hostname);
    },
    getObserveRoot() {
      return document.getElementById('gs_res_ccl_mid') || document.getElementById('gs_res_ccl') || document.body;
    },
    extractItems() {
      const cards = document.querySelectorAll('#gs_res_ccl_mid .gs_r.gs_or.gs_scl, .gs_r.gs_or.gs_scl');
      const items = [];
      for (const card of cards) {
        const ri = card.querySelector('.gs_ri');
        const rt = ri?.querySelector('h3.gs_rt');
        if (!ri || !rt) continue;

        const metaEl = ri.querySelector('.gs_a');
        const { venue, year, truncated, firstAuthorSurname, domainTail } = parseScholarMetaLine(
          metaEl?.textContent || ''
        );
        const { title, workType } = extractTitleAndWorkType(rt, domainTail, venue);
        if (!title) continue;

        const linkEl = rt.querySelector('a[href]');
        const citations = parseCitations(card);
        const doi = extractBareDoi(card);

        items.push({
          cardEl: card,
          filterTarget: card,
          badgeAnchor: rt,
          titleLinkEl: linkEl || null,
          title,
          firstAuthorSurname,
          url: linkEl?.href || '',
          doi,
          venue,
          venueDisplay: venue || (metaEl?.textContent || '').trim(),
          workType,
          truncated,
          year,
          citations,
        });
      }
      return items;
    },
  };

  NS.Adapters = NS.Adapters || [];
  NS.Adapters.push(adapter);
})();
