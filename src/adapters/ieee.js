/**
 * IEEE Xplore Angular SPA site adapter (hardened against Astra P1-7, P2-3, P2-4):
 * - Avoids parent/child double matching between `.List-results-items` and `xpl-results-item`,
 *   deduplicating strictly by IEEE document ID.
 * - Extracts `ieeeDocId` as a strong identity fallback key (`ieee:<id>`).
 * - Scopes detail-page DOI strictly to `.stats-document-abstract-doi` (never whole-page links)
 *   and normalizes to bare DOI.
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  function inferTypeFromHref(href, text) {
    if (/\/xpl\/conhome\//i.test(href || '')) return 'conference';
    if (/\/xpl\/RecentIssue\.jsp/i.test(href || '')) return 'journal';
    if (/\b(?:conference|symposium|workshop|proceedings)\b/i.test(text || '')) return 'conference';
    if (/\b(?:transactions|journal|letters|magazine)\b/i.test(text || '')) return 'journal';
    return '';
  }

  function extractDocId(href) {
    const m = String(href || '').match(/\/document\/(\d{5,12})(?:\/|$|[?#])/);
    return m ? m[1] : '';
  }

  function extractBareDoi(raw) {
    if (NS.AdapterBase?.extractBareDoi) return NS.AdapterBase.extractBareDoi(raw);
    if (!raw) return '';
    const m = String(raw).match(/(10\.\d{4,9}\/[^\s"<>#?&]+)/i);
    return m ? m[1].replace(/[.,;]+$/, '') : '';
  }

  function extractSearchItems() {
    // Prefer concrete `xpl-results-item` cards; only fall back to `.List-results-items` if no `xpl-results-item` exists
    const concrete = document.querySelectorAll('xpl-results-item');
    const cards = concrete.length > 0 ? concrete : document.querySelectorAll('.List-results-items');
    const items = [];
    const seenDocIds = new Set();

    for (const card of cards) {
      const titleHeading = card.querySelector('h3, h2');
      const titleLink =
        titleHeading?.querySelector('a[href*="/document/"]') ||
        card.querySelector('a.fw-bold[href*="/document/"], a[href*="/document/"]');
      if (!titleLink) continue;

      const title = (titleLink.textContent || '').replace(/\s+/g, ' ').trim();
      if (!title) continue;

      const ieeeDocId = extractDocId(titleLink.href);
      if (ieeeDocId) {
        if (seenDocIds.has(ieeeDocId)) continue;
        seenDocIds.add(ieeeDocId);
      }

      const venueLink = card.querySelector(
        '.description a[href*="/xpl/conhome/"], .description a[href*="/xpl/RecentIssue.jsp"], .description a[href*="/xpl/"]'
      );
      const venue = (venueLink?.textContent || '').replace(/\s+/g, ' ').trim();
      const expectedType = inferTypeFromHref(venueLink?.href || '', venue);

      const text = card.textContent || '';
      let year = null;
      const ym = text.match(/Year:\s*((?:19[7-9]\d|20[0-3]\d))/i);
      if (ym) year = Number(ym[1]);

      let citations = null;
      const cm = text.match(/Papers\s*\(\s*(\d+)\s*\)|Cited by:\s*Papers\s*\(\s*(\d+)\s*\)/i);
      if (cm) citations = Number(cm[1] || cm[2]);

      const anchor = titleHeading || titleLink.parentElement;

      items.push({
        cardEl: card,
        filterTarget: card,
        badgeAnchor: anchor,
        titleLinkEl: titleLink,
        title,
        url: titleLink.href,
        ieeeDocId,
        doi: '',
        venue,
        venueDisplay: venue,
        expectedType,
        year,
        citations,
      });
    }
    return items;
  }

  function extractDocumentPage() {
    const titleEl = document.querySelector('h1.document-title');
    if (!titleEl) return [];

    const title = (titleEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (!title) return [];

    const pubLink = document.querySelector('.stats-document-abstract-publishedIn a');
    const venue = (pubLink?.textContent || '').replace(/\s+/g, ' ').trim();
    const expectedType = inferTypeFromHref(pubLink?.href || '', venue);

    // P1-7 FIX: Strictly scope DOI lookup to the primary article's own abstract metadata container
    const doiLink = document.querySelector('.stats-document-abstract-doi a[href*="doi.org/"]');
    const doi = extractBareDoi(doiLink?.href || doiLink?.textContent || '');
    const ieeeDocId = extractDocId(location.pathname);

    let year = null;
    const dateEl = document.querySelector('.doc-abstract-pubdate, .doc-abstract-confdate');
    const ym = (dateEl?.textContent || '').match(/\b((?:19[7-9]\d|20[0-3]\d))\b/);
    if (ym) year = Number(ym[1]);

    return [
      {
        cardEl: titleEl.closest('.document-main-header') || titleEl.parentElement,
        filterTarget: null,
        badgeAnchor: titleEl,
        titleLinkEl: null,
        title,
        url: location.href,
        ieeeDocId,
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
    site: 'ieee',
    matches() {
      return /^ieeexplore\.ieee\.org$/i.test(location.hostname);
    },
    isDetailPage() {
      return /^\/document\/\d+/.test(location.pathname);
    },
    getObserveRoot() {
      return (
        document.querySelector('xpl-results-list') ||
        document.querySelector('.main-section') ||
        document.getElementById('LayoutWrapper') ||
        document.body
      );
    },
    extractItems() {
      if (this.isDetailPage()) return extractDocumentPage();
      return extractSearchItems();
    },
  };

  NS.Adapters = NS.Adapters || [];
  NS.Adapters.push(adapter);
})();
