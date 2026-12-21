/**
 * DBLP site adapter (hardened against Astra Round 1 P0-1/P1-7 & Round 2 P0-7/P2-4):
 * - Extracts venue strictly from DBLP's explicit `isPartOf` / `/db/` container (never author spans).
 * - On DBLP proceedings TOC pages, inspects the preceding section heading (`h2`/`h3` / `header`)
 *   above `ul.publ-list` to inherit `Short Papers`, `Posters`, `Demos`, `Workshops`, etc. (P0-7).
 * - Balanced-parenthesis bare DOI extraction.
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  const SECTION_NON_MAIN_RE =
    /\b(?:short\s+papers?|posters?|demos?|demonstrations?|workshops?|doctoral|tutorials?|keynotes?|panels?|extended\s+abstracts?|work[-\s]+in[-\s]+progress|wip|companion|industry\s+demos?|student\s+research)\b/i;

  function extractBareDoi(href) {
    if (NS.AdapterBase?.extractBareDoi) return NS.AdapterBase.extractBareDoi(href);
    if (!href) return '';
    const m = String(href).match(/(10\.\d{4,9}\/[^\s"<>#?&]+)/i);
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

  function extractBooktitle(entry) {
    const parts = entry.querySelectorAll('cite.data span[itemprop="isPartOf"] span[itemprop="name"]');
    if (parts.length > 0) {
      return Array.from(parts)
        .map((el) => (el.textContent || '').trim())
        .filter(Boolean)
        .join(' ');
    }
    const venueDbLink = entry.querySelector('cite.data a[href*="/db/"] span[itemprop="name"]');
    if (venueDbLink) return (venueDbLink.textContent || '').trim();
    return '';
  }

  /**
   * P0-7 FIX: On DBLP proceedings TOC pages (`/db/conf/...`), read the section heading
   * (`<header><h2>Short Papers</h2></header>` or `<h2>`/`<h3>`) preceding `ul.publ-list`.
   */
  function extractProceedingsSectionHeading(entry) {
    const list = entry.closest?.('ul.publ-list');
    if (!list) return '';
    let prev = list.previousElementSibling;
    let steps = 0;
    while (prev && steps < 4) {
      const tag = (prev.tagName || '').toUpperCase();
      if (tag === 'HEADER' || tag === 'H2' || tag === 'H3') {
        const heading = prev.querySelector?.('h2, h3') || prev;
        const txt = (heading.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && !/^(?:19|20)\d{2}$/.test(txt)) return txt;
      }
      prev = prev.previousElementSibling;
      steps++;
    }
    return '';
  }

  function extractExpectedType(entry) {
    const cls = entry.classList;
    if (cls.contains('inproceedings')) return 'conference';
    if (cls.contains('article')) return 'journal';
    return '';
  }

  function extractPubType(entry, sectionHeading = '') {
    const cls = entry.classList;
    const parts = [];
    if (cls.contains('informal')) parts.push('informal');
    if (cls.contains('editor')) parts.push('editorial');
    if (sectionHeading && SECTION_NON_MAIN_RE.test(sectionHeading)) {
      parts.push(sectionHeading.slice(0, 60));
    }
    return parts.join(' ');
  }

  function extractPrimaryLink(entry) {
    const doiLink = entry.querySelector('nav.publ a[href*="doi.org/"]');
    if (doiLink) return { url: doiLink.href, doi: extractBareDoi(doiLink.href) };
    const eeLink = entry.querySelector('nav.publ li.ee a[href]');
    if (eeLink) return { url: eeLink.href, doi: extractBareDoi(eeLink.href) };
    const recLink = entry.querySelector('nav.publ a[href*="/rec/"]');
    return { url: recLink?.href || '', doi: '' };
  }

  const adapter = {
    site: 'dblp',
    matches() {
      return /^(?:dblp\.org|dblp\.uni-trier\.de|dblp\.dagstuhl\.de)$/i.test(location.hostname);
    },
    getObserveRoot() {
      return (
        document.getElementById('completesearch-publs') ||
        document.getElementById('publ-section') ||
        document.getElementById('main') ||
        document.body
      );
    },
    extractItems() {
      const entries = document.querySelectorAll('li.entry');
      const items = [];
      const isTocPage = /^\/db\/conf\//i.test(location.pathname || '');
      for (const entry of entries) {
        const titleEl = entry.querySelector('cite.data span.title');
        if (!titleEl) continue;

        const title = (titleEl.textContent || '').replace(/\s+/g, ' ').replace(/\.\s*$/, '').trim();
        if (!title) continue;

        const dblpKey = (entry.id || '').trim();
        const booktitle = extractBooktitle(entry);
        const sectionHeading = isTocPage ? extractProceedingsSectionHeading(entry) : '';
        const yearEl = entry.querySelector('cite.data span[itemprop="datePublished"]');
        const year = yearEl ? Number((yearEl.textContent || '').trim()) || null : null;
        const { url, doi } = extractPrimaryLink(entry);
        const titleLinkEl = entry.querySelector('nav.publ li.ee a[href]') || null;

        const isInformal = entry.classList.contains('informal') || /^journals\/corr\//i.test(dblpKey);

        items.push({
          cardEl: entry,
          filterTarget: entry,
          badgeAnchor: titleEl,
          titleLinkEl,
          title,
          url,
          doi,
          dblpKey: isInformal ? '' : dblpKey,
          dblpTrackChecked: Boolean(isTocPage && sectionHeading),
          booktitle: isInformal ? '' : booktitle,
          venue: isInformal ? '' : booktitle,
          venueDisplay: booktitle || dblpKey,
          expectedType: extractExpectedType(entry),
          pubType: extractPubType(entry, sectionHeading),
          year,
          citations: null,
        });
      }
      return items;
    },
  };

  NS.Adapters = NS.Adapters || [];
  NS.Adapters.push(adapter);
})();
