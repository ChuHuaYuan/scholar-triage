/**
 * CNKI (知网) site adapter (hardened against Astra Round 2 P1-4, P2-4, P2-7):
 * - NEVER blindly forces `expectedType: 'journal', langHint: 'zh'` on all CNKI records!
 * - Inspects `dbcode` (CJFD/CJFQ vs CDFD/CMFD vs CPFD/IPFD vs CCND vs SCPD) and `td.data` /
 *   detail metadata to exclude dissertations (硕博论文), conferences (会议), newspapers (报纸),
 *   patents (专利), and books (图书) from journal tier badges.
 * - Detects English vs Chinese language dynamically (`（英文版）`/`（英文）` or ASCII title -> `'en'`).
 * - Strictly preserves HTML table structure (mounts inside `td.name` after `a.fz14`).
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  function extractBareDoi(raw) {
    if (NS.AdapterBase?.extractBareDoi) return NS.AdapterBase.extractBareDoi(raw);
    if (!raw) return '';
    const m = String(raw).match(/(10\.\d{4,9}\/[^\s"<>#;?&]+)/i);
    return m ? m[1].replace(/[.,;]+$/, '') : '';
  }

  function cleanCnkiTitle(text) {
    return String(text || '')
      .replace(/\s+/g, ' ')
      .replace(/^\s*(?:网络首发|优先出版|增强出版)\s*/, '')
      .trim();
  }

  /**
   * P1-4 FIX: Classify CNKI resource type via `dbcode` (URL/data attr) & `td.data` text.
   */
  function classifyCnkiDocType(href, dataColText = '', sourceText = '') {
    const dbMatch = String(href || '').match(/[?&]dbcode=([A-Z]{4})/i);
    const db = dbMatch ? dbMatch[1].toUpperCase() : '';
    const col = String(dataColText || '').trim();
    const src = String(sourceText || '').trim();

    if (/^(?:CDFD|CMFD)$/i.test(db) || /(?:博士|硕士|学位论文)/.test(col)) {
      return { expectedType: '', workType: 'dissertation' };
    }
    if (/^(?:CPFD|IPFD|CFFD)$/i.test(db) || /(?:会议|国际会议)/.test(col) || /会议论文集/.test(src)) {
      return { expectedType: 'conference', workType: 'conference' };
    }
    if (/^CCND$/i.test(db) || /报纸/.test(col)) {
      return { expectedType: '', workType: 'newspaper' };
    }
    if (/^(?:SCPD|SCOD)$/i.test(db) || /专利/.test(col)) {
      return { expectedType: '', workType: 'patent' };
    }
    if (/^(?:BDZK|CYFD|SCSD)$/i.test(db) || /(?:图书|年鉴|标准)/.test(col)) {
      return { expectedType: '', workType: 'book' };
    }
    if (/^(?:CJFD|CJFQ|CJFN|WWJD|CRLD)$/i.test(db) || /(?:期刊|特色期刊|学术期刊|辑刊)/.test(col)) {
      return { expectedType: 'journal', workType: 'journal' };
    }
    // When neither dbcode nor resource-type column is present, leave expectedType empty (never force journal!)
    return { expectedType: '', workType: '' };
  }

  function detectJournalLangHint(journalName) {
    const s = String(journalName || '').trim();
    if (!s) return '';
    if (/[（(]\s*(?:英文版?|english(?:\s+edition)?)\s*[）)]/i.test(s)) return 'en';
    if (/[\u4e00-\u9fff]/.test(s)) return 'zh';
    if (/[A-Za-z]{2,}/.test(s)) return 'en';
    return '';
  }

  function extractTableItems() {
    const rows = document.querySelectorAll('table.result-table-list tbody tr');
    const items = [];

    for (const tr of rows) {
      const nameTd = tr.querySelector('td.name');
      const titleLink = nameTd?.querySelector('a.fz14') || nameTd?.querySelector('a[href]');
      if (!nameTd || !titleLink) continue;

      const title = cleanCnkiTitle(titleLink.textContent || '');
      if (!title) continue;

      const sourceTd = tr.querySelector('td.source');
      const sourceLink = sourceTd?.querySelector('a');
      const journal = (sourceLink?.textContent || sourceTd?.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();

      const dataColText = (tr.querySelector('td.data')?.textContent || '').replace(/\s+/g, ' ').trim();
      const { expectedType, workType } = classifyCnkiDocType(
        titleLink.href || tr.getAttribute?.('data-dbcode') || '',
        dataColText,
        journal
      );
      const langHint = detectJournalLangHint(journal);

      const dateText = (tr.querySelector('td.date')?.textContent || '').trim();
      const ym = dateText.match(/\b((?:19[7-9]\d|20[0-3]\d))\b/);
      const year = ym ? Number(ym[1]) : null;

      let citations = null;
      const quoteText = (tr.querySelector('td.quote')?.textContent || '').trim();
      const cm = quoteText.match(/(\d+)/);
      if (cm) citations = Number(cm[1]);

      items.push({
        cardEl: tr,
        filterTarget: tr,
        badgeAnchor: titleLink,
        titleLinkEl: titleLink,
        title,
        url: titleLink.href,
        doi: '',
        journal,
        venue: journal,
        venueDisplay: journal,
        expectedType,
        workType,
        langHint,
        year,
        citations,
      });
    }
    return items;
  }

  function extractDetailPage() {
    const titleEl = document.querySelector('.wx-tit h1, h1');
    if (!titleEl) return [];

    const title = cleanCnkiTitle(titleEl.textContent || '');
    if (!title) return [];

    const journalEl = document.querySelector('.top-tip span a, .journal-title a, .sourinfo p.title a');
    const journal = (journalEl?.textContent || '').replace(/\s+/g, ' ').trim();
    const topTipText = (document.querySelector('.top-tip')?.textContent || '').replace(/\s+/g, ' ').trim();
    const { expectedType, workType } = classifyCnkiDocType(location.href, topTipText, journal);
    const langHint = detectJournalLangHint(journal);

    let doi = '';
    for (const li of document.querySelectorAll('li.top-space, .rowtit, .funds')) {
      const t = li.textContent || '';
      if (/DOI/i.test(t)) {
        const found = extractBareDoi(t);
        if (found) {
          doi = found;
          break;
        }
      }
    }

    return [
      {
        cardEl: titleEl.closest('.doc-top, .wx-tit') || titleEl.parentElement,
        filterTarget: null,
        badgeAnchor: titleEl,
        titleLinkEl: null,
        title,
        url: location.href,
        doi,
        journal,
        venue: journal,
        venueDisplay: journal,
        expectedType,
        workType,
        langHint,
        year: null,
        citations: null,
      },
    ];
  }

  const adapter = {
    site: 'cnki',
    classifyCnkiDocType,
    detectJournalLangHint,
    matches() {
      return /^(?:kns\.cnki\.net|www\.cnki\.net|chn\.oversea\.cnki\.net)$/i.test(location.hostname);
    },
    isDetailPage() {
      return /\/kcms2?\/article\/abstract/i.test(location.pathname);
    },
    getObserveRoot() {
      return (
        document.getElementById('gridTable') ||
        document.getElementById('ModuleSearchResult') ||
        document.querySelector('.search-main') ||
        document.body
      );
    },
    extractItems() {
      if (this.isDetailPage()) return extractDetailPage();
      return extractTableItems();
    },
  };

  NS.Adapters = NS.Adapters || [];
  NS.Adapters.push(adapter);
})();
