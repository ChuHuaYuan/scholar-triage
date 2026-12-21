/**
 * Semantic Scholar React SPA adapter (www.semanticscholar.org).
 * - Strictly non-destructive: NEVER moves or clones React-managed DOM nodes.
 * - Handles search result rows (`.cl-paper-row`) and paper detail pages (`/paper/...`).
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  function extractBareDoi(raw) {
    if (NS.AdapterBase?.extractBareDoi) return NS.AdapterBase.extractBareDoi(raw);
    if (!raw) return '';
    const m = String(raw).match(/(10\.\d{4,9}\/[^\s"<>#?&]+)/i);
    return m ? m[1].replace(/[.,;]+$/, '') : '';
  }

  function extractBareArxivId(raw) {
    if (NS.AdapterBase?.extractBareArxivId) return NS.AdapterBase.extractBareArxivId(raw);
    if (!raw) return '';
    const m = String(raw).match(/(?:arxiv:|\/abs\/|\/pdf\/|^)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v\d+)?(?:\.pdf)?/i);
    return m ? m[1] : '';
  }

  function extractSearchItems() {
    const rows = document.querySelectorAll('.cl-paper-row, [data-test-id="search-result"]');
    const items = [];
    const seen = new Set();

    for (const row of rows) {
      const titleLink =
        row.querySelector('a[data-test-id="title-link"]') ||
        row.querySelector('.cl-paper-title a[href*="/paper/"]') ||
        row.querySelector('h3 a[href*="/paper/"], h2 a[href*="/paper/"]');
      if (!titleLink) continue;

      const title = (titleLink.textContent || '').replace(/\s+/g, ' ').trim();
      if (!title) continue;

      const key = titleLink.href || title;
      if (seen.has(key)) continue;
      seen.add(key);

      const anchor =
        titleLink.closest('.cl-paper-title, h3, h2') || titleLink.parentElement;

      const venueEl =
        row.querySelector('[data-test-id="venue-metadata"]') ||
        row.querySelector('.cl-paper-venue');
      const venue = (venueEl?.textContent || '').replace(/\s+/g, ' ').trim();

      const yearEl =
        row.querySelector('[data-test-id="paper-year"]') ||
        row.querySelector('.cl-paper-pubdates');
      const ym = (yearEl?.textContent || '').match(/\b((?:19[7-9]\d|20[0-3]\d))\b/);
      const year = ym ? Number(ym[1]) : null;

      let citations = null;
      const citeEl = row.querySelector('[data-test-id="total-citations-stat"], .cl-paper-stats__citation-pdp-link');
      if (citeEl) {
        const cm = (citeEl.textContent || '').replace(/,/g, '').match(/(\d+)/);
        if (cm) citations = Number(cm[1]);
      }

      // P2-2 FIX: Normalize full arXiv PDF/abs URL to bare arXiv ID (e.g. `2401.12345`)
      const arxivLink = row.querySelector('a[href*="arxiv.org/abs/"], a[href*="arxiv.org/pdf/"]');
      const arxivId = arxivLink ? extractBareArxivId(arxivLink.href) : '';

      items.push({
        cardEl: row,
        filterTarget: row,
        badgeAnchor: anchor,
        titleLinkEl: titleLink,
        title,
        url: titleLink.href,
        doi: '',
        arxivId,
        venue,
        venueDisplay: venue,
        year,
        citations,
      });
    }
    return items;
  }

  function extractDetailPage() {
    const titleEl = document.querySelector('h1[data-test-id="paper-detail-title"]');
    if (!titleEl) return [];

    const title = (titleEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (!title) return [];

    const venueEl = document.querySelector('[data-test-id="venue-metadata"], .paper-meta-item [data-heap-id="paper_meta_venue"]');
    const venue = (venueEl?.textContent || '').replace(/\s+/g, ' ').trim();

    const doiEl = document.querySelector('a.doi__link[href*="doi.org/"], [data-test-id="paper-doi"] a');
    const doi = extractBareDoi(doiEl?.href || doiEl?.textContent || '');

    const yearEl = document.querySelector('[data-test-id="paper-year"]');
    const ym = (yearEl?.textContent || '').match(/\b((?:19[7-9]\d|20[0-3]\d))\b/);
    const year = ym ? Number(ym[1]) : null;

    return [
      {
        cardEl: titleEl.closest('.fresh-paper-detail-page__header') || titleEl.parentElement,
        filterTarget: null,
        badgeAnchor: titleEl,
        titleLinkEl: null,
        title,
        url: location.href,
        doi,
        venue,
        venueDisplay: venue,
        year,
        citations: null,
      },
    ];
  }

  const adapter = {
    site: 'semantic-scholar',
    matches() {
      return /^(?:www\.)?semanticscholar\.org$/i.test(location.hostname);
    },
    isDetailPage() {
      return /^\/paper\//i.test(location.pathname);
    },
    getObserveRoot() {
      return (
        document.querySelector('.result-page') ||
        document.querySelector('main') ||
        document.getElementById('main-content') ||
        document.body
      );
    },
    extractItems() {
      if (this.isDetailPage()) return extractDetailPage();
      return extractSearchItems();
    },
  };

  NS.Adapters = NS.Adapters || [];
  NS.Adapters.push(adapter);
})();
