/**
 * ACM Digital Library adapter (dl.acm.org).
 * - Handles search results (`li.search__item`) and paper detail pages (`/doi/...`).
 * - Extracts bare DOI directly from ACM's `/doi/` URL path and disambiguates journal vs conference.
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  function extractBareDoi(raw) {
    if (NS.AdapterBase?.extractBareDoi) return NS.AdapterBase.extractBareDoi(raw);
    if (!raw) return '';
    const m = String(raw).match(/(10\.\d{4,9}\/[^\s"<>#?]+)/i);
    return m ? m[1].replace(/[.,;]+$/, '') : '';
  }

  function inferType(venueEl, venueText) {
    const href = venueEl?.href || venueEl?.closest?.('a')?.href || '';
    if (/\/journal\//i.test(href) || /\/toc\//i.test(href)) return 'journal';
    if (/\/proceedings\//i.test(href)) return 'conference';
    if (/\b(?:transactions|journal|magazine|letters|surveys|communications of the acm)\b/i.test(venueText || '')) {
      return 'journal';
    }
    if (/\b(?:proceedings|conference|symposium|workshop)\b/i.test(venueText || '')) {
      return 'conference';
    }
    return '';
  }

  function extractSearchItems() {
    const cards = document.querySelectorAll('li.search__item, .issue-item-container');
    const items = [];
    const seen = new Set();

    for (const card of cards) {
      const titleEl = card.querySelector('.issue-item__title');
      const titleLink = titleEl?.querySelector('a[href*="/doi/"]') || card.querySelector('h5 a[href*="/doi/"]');
      if (!titleEl || !titleLink) continue;

      const title = (titleLink.textContent || '').replace(/\s+/g, ' ').trim();
      if (!title) continue;

      const doi = extractBareDoi(titleLink.href);
      const dedupeKey = doi || titleLink.href;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const venueEl =
        card.querySelector('.epub-section__title') ||
        card.querySelector('.issue-item__detail a[href*="/doi/proceedings/"]') ||
        card.querySelector('.issue-item__detail a[href*="/journal/"]') ||
        card.querySelector('.issue-item__detail a');
      const venue = (venueEl?.textContent || '').replace(/\s+/g, ' ').trim();
      const expectedType = inferType(venueEl, venue);

      const dateText = card.querySelector('.bookPubDate, .issue-item__detail')?.textContent || '';
      const ym = dateText.match(/\b((?:19[7-9]\d|20[0-3]\d))\b/);
      const year = ym ? Number(ym[1]) : null;

      let citations = null;
      const citeEl = card.querySelector('.citation span, .metric .citation');
      if (citeEl) {
        const cm = (citeEl.textContent || '').replace(/,/g, '').match(/(\d+)/);
        if (cm) citations = Number(cm[1]);
      }

      items.push({
        cardEl: card,
        filterTarget: card,
        badgeAnchor: titleEl,
        titleLinkEl: titleLink,
        title,
        url: titleLink.href,
        doi,
        venue,
        venueDisplay: venue,
        expectedType,
        year,
        citations,
      });
    }
    return items;
  }

  function extractDetailPage() {
    const titleEl = document.querySelector('h1.citation__title');
    if (!titleEl) return [];

    const title = (titleEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (!title) return [];

    const doi = extractBareDoi(location.pathname);
    const venueEl = document.querySelector('.epub-section__title, .issue-item__detail a');
    const venue = (venueEl?.textContent || '').replace(/\s+/g, ' ').trim();
    const expectedType = inferType(venueEl, venue);

    const dateText = document.querySelector('.CitationCoverDate, .epub-section__date')?.textContent || '';
    const ym = dateText.match(/\b((?:19[7-9]\d|20[0-3]\d))\b/);
    const year = ym ? Number(ym[1]) : null;

    return [
      {
        cardEl: titleEl.closest('.citation') || titleEl.parentElement,
        filterTarget: null,
        badgeAnchor: titleEl,
        titleLinkEl: null,
        title,
        url: location.href,
        doi,
        venue,
        venueDisplay: venue,
        expectedType,
        year,
        citations: null,
      },
    ];
  }

  const adapter = {
    site: 'acm',
    matches() {
      return /^dl\.acm\.org$/i.test(location.hostname);
    },
    isDetailPage() {
      return /^\/doi\/(?:abs\/|fullHtml\/)?10\./i.test(location.pathname);
    },
    getObserveRoot() {
      return (
        document.querySelector('.search-result__xsl-body') ||
        document.querySelector('.items-results') ||
        document.querySelector('main') ||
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
