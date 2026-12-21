/**
 * arXiv site adapter (/search/*, /list/*, /abs/*) — hardened against Astra P1-2, P1-7, P2-3:
 * - On /abs/*, reads Journal-ref strictly by row label ("Journal ref") rather than blind
 *   first `td.tablecell.jref` (which can be Report-no!).
 * - Separates arXiv's own DataCite DOI (`#arxiv-doi-link`) from formal `publishedDoi` (`td.tablecell.doi`).
 * - Extracts arXiv ID from href first (and trims text before stripping `arXiv:`), fixing newline bugs.
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  function cleanLabelPrefix(text, prefixRe) {
    return String(text || '').trim().replace(prefixRe, '').replace(/\s+/g, ' ').trim();
  }

  function parseArxivId(href, fallbackText) {
    const h = String(href || '').trim();
    const mHref = h.match(/\/abs\/([^?#]+)/i);
    if (mHref) return mHref[1].replace(/v\d+$/i, '');
    const t = String(fallbackText || '').trim().replace(/^arXiv:\s*/i, '').trim();
    return t.replace(/v\d+$/i, '');
  }

  function extractBareDoi(raw) {
    if (NS.AdapterBase?.extractBareDoi) return NS.AdapterBase.extractBareDoi(raw);
    if (!raw) return '';
    const m = String(raw).match(/(10\.\d{4,9}\/[^\s"<>#?&]+)/i);
    return m ? m[1].replace(/[.,;]+$/, '') : '';
  }

  function yearFromArxivId(id) {
    const m = String(id || '').match(/^(\d{2})\d{2}\./);
    return m ? 2000 + Number(m[1]) : null;
  }

  function extractSearchItems() {
    const cards = document.querySelectorAll('li.arxiv-result');
    const items = [];
    for (const card of cards) {
      const titleEl = card.querySelector('p.title');
      const idLink = card.querySelector('p.list-title a[href*="/abs/"]');
      if (!titleEl || !idLink) continue;

      const title = (titleEl.textContent || '').replace(/\s+/g, ' ').trim();
      const arxivId = parseArxivId(idLink.href, idLink.textContent);
      const commentsEl = card.querySelector('p.comments');
      const comments = cleanLabelPrefix(commentsEl?.textContent || '', /^Comments:\s*/i);
      const jrefEl = card.querySelector('p.journal-ref, span.journal-ref');
      const journalRef = cleanLabelPrefix(jrefEl?.textContent || '', /^Journal\s*ref:\s*/i);
      const absEl = card.querySelector('span.abstract-full') || card.querySelector('span.abstract-short');
      const abstract = (absEl?.textContent || '').replace(/\s+/g, ' ').trim();

      let year = null;
      const dateMatch = (card.textContent || '').match(/Submitted\s+\d+\s+[A-Za-z]+,\s+(\d{4})/i);
      if (dateMatch) year = Number(dateMatch[1]);
      else year = yearFromArxivId(arxivId);

      items.push({
        cardEl: card,
        filterTarget: card,
        badgeAnchor: titleEl,
        titleLinkEl: idLink,
        title,
        url: idLink.href,
        arxivId,
        doi: '',
        publishedDoi: '',
        comments,
        journalRef,
        abstract,
        venueDisplay: journalRef || (comments ? `Comments: ${comments.slice(0, 90)}` : `arXiv:${arxivId}`),
        year,
        citations: null,
      });
    }
    return items;
  }

  function extractListItems() {
    const dts = document.querySelectorAll('#articles dt, dl dt');
    const items = [];
    for (const dt of dts) {
      const dd = dt.nextElementSibling;
      if (!dd || dd.tagName !== 'DD') continue;

      const titleEl = dd.querySelector('.list-title');
      const idLink = dt.querySelector('a[title="Abstract"], a[href*="/abs/"]');
      if (!titleEl || !idLink) continue;

      const title = cleanLabelPrefix(titleEl.textContent || '', /^Title:\s*/i);
      if (!title) continue;

      const arxivId = parseArxivId(idLink.href, idLink.textContent);
      const commentsEl = dd.querySelector('.list-comments');
      const comments = cleanLabelPrefix(commentsEl?.textContent || '', /^Comments:\s*/i);
      const jrefEl = dd.querySelector('.list-journal-ref');
      const journalRef = cleanLabelPrefix(jrefEl?.textContent || '', /^Journal-ref:\s*/i);
      const absEl = dd.querySelector('p.mathjax');
      const abstract = (absEl?.textContent || '').replace(/\s+/g, ' ').trim();

      items.push({
        cardEl: dd,
        filterTarget: dd,
        extraFilterEls: [dt],
        badgeAnchor: titleEl,
        titleLinkEl: idLink,
        title,
        url: idLink.href,
        arxivId,
        doi: '',
        publishedDoi: '',
        comments,
        journalRef,
        abstract,
        venueDisplay: journalRef || (comments ? `Comments: ${comments.slice(0, 90)}` : `arXiv:${arxivId}`),
        year: yearFromArxivId(arxivId),
        citations: null,
      });
    }
    return items;
  }

  function findMetaCellByLabel(labelRe) {
    const rows = document.querySelectorAll('.metatable tr');
    for (const tr of rows) {
      const lbl = (tr.querySelector('td.tablecell.label')?.textContent || '').trim();
      if (labelRe.test(lbl)) {
        const cells = tr.querySelectorAll('td.tablecell');
        return cells.length >= 2 ? cells[1] : null;
      }
    }
    return null;
  }

  function extractAbsPage() {
    const titleEl = document.querySelector('h1.title');
    if (!titleEl) return [];

    const title = cleanLabelPrefix(titleEl.textContent || '', /^Title:\s*/i);
    const commentsCell = findMetaCellByLabel(/^comments/i) || document.querySelector('td.tablecell.comments');
    const comments = (commentsCell?.textContent || '').replace(/\s+/g, ' ').trim();

    // P1-2 FIX: Distinguish Journal-ref from Report-no by checking row label!
    const jrefCell = findMetaCellByLabel(/journal[\s-]*ref/i);
    const journalRef = (jrefCell?.textContent || '').replace(/\s+/g, ' ').trim();

    // Separate formal related DOI (`td.tablecell.doi`) from arXiv's own DataCite DOI (`#arxiv-doi-link`)
    const relatedDoiCell = findMetaCellByLabel(/related\s+doi/i) || document.querySelector('td.tablecell.doi');
    const relatedDoiHref = relatedDoiCell?.querySelector('a[href*="doi.org/"]')?.href || relatedDoiCell?.textContent || '';
    const publishedDoi = extractBareDoi(relatedDoiHref);

    const abstract = (document.querySelector('blockquote.abstract')?.textContent || '').replace(/\s+/g, ' ').trim();
    const arxivId = parseArxivId(location.pathname, '');

    let year = null;
    const dateline = document.querySelector('.dateline')?.textContent || '';
    const ym = dateline.match(/\b(199\d|20[0-3]\d)\b/);
    if (ym) year = Number(ym[1]);
    else year = yearFromArxivId(arxivId);

    return [
      {
        cardEl: document.getElementById('abs') || titleEl.parentElement,
        filterTarget: null,
        badgeAnchor: titleEl,
        titleLinkEl: null,
        title,
        url: location.href,
        arxivId,
        doi: publishedDoi, // Never put arXiv's own 10.48550/arXiv.* as formal doi
        publishedDoi,
        comments,
        journalRef,
        abstract,
        venueDisplay: journalRef || comments || `arXiv:${arxivId}`,
        year,
        citations: null,
      },
    ];
  }

  const adapter = {
    site: 'arxiv',
    matches() {
      return /^arxiv\.org$/i.test(location.hostname);
    },
    isDetailPage() {
      return /^\/abs\//.test(location.pathname);
    },
    getObserveRoot() {
      return (
        document.getElementById('articles') ||
        document.querySelector('ol.breathe-horizontal') ||
        document.getElementById('abs') ||
        document.getElementById('content') ||
        document.body
      );
    },
    extractItems() {
      if (location.pathname.startsWith('/abs/')) return extractAbsPage();
      if (location.pathname.startsWith('/list/')) return extractListItems();
      return extractSearchItems();
    },
  };

  NS.Adapters = NS.Adapters || [];
  NS.Adapters.push(adapter);
})();
