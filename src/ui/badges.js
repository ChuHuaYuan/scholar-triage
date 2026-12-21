/**
 * Inline badge & title-translation renderer (hardened against Astra P1-3, P1-7):
 * - Pure DOM APIs (createElement + textContent), ZERO innerHTML.
 * - `canonicalPaperUrl()` normalizes bare DOI so `https://doi.org/` is NEVER double-prefixed.
 * - Clears stale `.cs-v2-zh` nodes on recycled cards even when the new paper has no translation yet.
 * - Uses paperId callbacks (never stale record closures).
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    el.setAttribute('data-cs-owned', '1');
    return el;
  }

  function isSafeHttpUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' || u.protocol === 'http:';
    } catch {
      return false;
    }
  }

  function extractBareDoi(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const m = raw.trim().match(/(10\.\d{4,9}\/[^\s"<>#?&]+)/i);
    if (!m) return '';
    let doi = m[1];
    while (doi.length > 0) {
      const last = doi[doi.length - 1];
      if (last === '.' || last === ',' || last === ';') {
        doi = doi.slice(0, -1);
        continue;
      }
      if (last === ')' && (doi.match(/\)/g) || []).length > (doi.match(/\(/g) || []).length) {
        doi = doi.slice(0, -1);
        continue;
      }
      if (last === ']' && (doi.match(/\]/g) || []).length > (doi.match(/\[/g) || []).length) {
        doi = doi.slice(0, -1);
        continue;
      }
      break;
    }
    return doi;
  }

  function canonicalPaperUrl(record) {
    if (!record) return '';
    const bareDoi = extractBareDoi(record.publishedDoi || record.doi || '');
    if (bareDoi) return `https://doi.org/${bareDoi}`;
    if (record.url && isSafeHttpUrl(record.url)) return record.url;
    return '';
  }

  function buildRankTooltip(match) {
    if (!match) return '';
    const lines = [];
    if (match.venue) {
      const typeLabel = match.venue.type === 'journal' ? '期刊' : '会议';
      lines.push(`${match.venue.fullName} (${typeLabel} · CCF-${match.venue.rank})`);
    }
    if (match.status === 'ambiguous' && Array.isArray(match.candidates)) {
      lines.push('可能对应多个刊物/会议：');
      for (const c of match.candidates) {
        lines.push(`• ${c.fullName} [${c.type === 'journal' ? '期刊' : '会议'} · CCF-${c.rank}]`);
      }
    }
    if (match.reason) lines.push(match.reason);
    if (match.status === 'confirmed' && match.trackVerified === false) {
      lines.push('提示：命中会议系列，列表未标明长文/短文分组，是否为主会正式长文请结合原页核验');
    }
    lines.push('口径：CCF 第七版 (2026)');
    return lines.join('\n');
  }

  function renderRankBadge(match, settings) {
    if (!match || match.status === 'unknown') return null;
    if (match.status === 'probable' && settings && !settings.showProbableBadges) return null;
    if (match.status === 'ambiguous' && settings && !settings.showAmbiguousBadges) return null;

    let cls = 'cs-v2-badge ';
    if (match.status === 'confirmed' && match.rank) {
      cls += `cs-v2-rank-${match.rank}`;
    } else if (match.nonMainTrack) {
      cls += 'cs-v2-nonmain';
    } else if (match.status === 'ambiguous') {
      cls += 'cs-v2-ambiguous';
    } else {
      cls += 'cs-v2-probable';
    }

    const badge = createEl('span', cls, match.displayLabel || `CCF-${match.rank || '?'}`);
    badge.title = buildRankTooltip(match);
    return badge;
  }

  function buildSciTooltip(sci) {
    if (!sci) return '';
    const lines = [];
    lines.push(sci.name);
    if (sci.casTier) {
      const cat = sci.casCategory ? `${sci.casCategory} · ` : '';
      lines.push(`中科院 2025 终版：${cat}${sci.casTier}区${sci.isTop ? ' Top' : ''}`);
    }
    if (sci.jcrQuartile || sci.jcrIf !== null) {
      const parts = [];
      if (sci.jcrQuartile) parts.push(sci.jcrMultiQuartile ? `${sci.jcrQuartile} (多学科最佳分区)` : sci.jcrQuartile);
      if (sci.jcrIf !== null) parts.push(`IF ${sci.jcrIfLt ? '<' : ''}${sci.jcrIf}`);
      lines.push(`JCR 2024：${parts.join(' · ')}`);
    }
    if (sci.wos) lines.push(`收录：${sci.wos}`);
    if (Array.isArray(sci.issns) && sci.issns.length > 0) {
      lines.push(`ISSN：${sci.issns.join(' / ')}`);
    }
    lines.push(`匹配方式：${sci.matchSource === 'issn' ? 'ISSN 精确匹配 (CrossRef 补全)' : '刊名精确匹配'}`);
    return lines.join('\n');
  }

  function renderSciBadges(sci, settings) {
    if (!sci || settings?.showSciBadges === false) return [];
    const nodes = [];
    const tip = buildSciTooltip(sci);

    if (sci.casTier) {
      const cls =
        sci.casTier === 1 && sci.isTop
          ? 'cs-v2-badge cs-v2-cas-1-top'
          : `cs-v2-badge cs-v2-cas-${sci.casTier}`;
      const label = `中科院${sci.casTier}区${sci.isTop ? ' Top' : ''}`;
      const el = createEl('span', cls, label);
      el.title = tip;
      nodes.push(el);
    }

    if (sci.jcrQuartile || (settings?.showJcrIf !== false && sci.jcrIf !== null)) {
      const parts = [];
      if (sci.jcrQuartile) parts.push(`JCR24 ${sci.jcrQuartile}`);
      if (settings?.showJcrIf !== false && sci.jcrIf !== null) {
        const ifText = `${sci.jcrIfLt ? '<' : ''}${sci.jcrIf}`;
        parts.push(sci.jcrQuartile ? `IF ${ifText}` : `IF24 ${ifText}`);
      }
      if (parts.length > 0) {
        const el = createEl('span', 'cs-v2-badge cs-v2-jcr', parts.join(' · '));
        el.title = tip;
        nodes.push(el);
      }
    }
    return nodes;
  }

  function renderCnBadge(cn) {
    if (!cn || !cn.tier) return null;
    const el = createEl('span', `cs-v2-badge cs-v2-cn-${cn.tier}`, cn.displayLabel || `CCF高质量 ${cn.tier}`);
    el.title = `${cn.name}\n${cn.reason || 'CCF 计算领域高质量科技期刊分级目录 (2025)'}`;
    return el;
  }

  function renderWarningBadge(warning) {
    if (!warning) return null;
    const cls = warning.isLatestYear ? 'cs-v2-badge cs-v2-warn-latest' : 'cs-v2-badge cs-v2-warn-past';
    const el = createEl('span', cls, warning.displayLabel || `⚠️ 预警(${warning.year})`);
    const lines = [
      `${warning.name} (${warning.issn || ''})`,
      `中科院《国际期刊预警名单》${warning.year} 年：${warning.reason}`,
      '提示：中科院历年预警名单不合并使用，请结合当前年度审慎参考。',
    ];
    el.title = lines.join('\n');
    return el;
  }

  function mountOrUpdateRow(record, { settings, onToggleRead, onCopyUrl, onCopyBibtex }) {
    const anchor = record.badgeAnchor;
    if (!anchor || !anchor.isConnected) return;
    const parent = anchor.parentElement;
    if (!parent) return;

    let row = parent.querySelector(`:scope > .cs-v2-row[data-cs-paper-id="${CSS.escape(record.paperId)}"]`);
    if (!row) {
      const stale = parent.querySelector(':scope > .cs-v2-row[data-cs-owned="1"]');
      if (stale) stale.remove();
      row = createEl('div', 'cs-v2-row');
      row.setAttribute('data-cs-paper-id', record.paperId);
      const zhSibling = parent.querySelector(`:scope > .cs-v2-zh[data-cs-zh-for="${CSS.escape(record.paperId)}"]`);
      if (zhSibling) {
        zhSibling.insertAdjacentElement('afterend', row);
      } else {
        anchor.insertAdjacentElement('afterend', row);
      }
    }

    while (row.firstChild) row.removeChild(row.firstChild);

    // 1. CCF 2026 4-state badge
    const rankBadge = renderRankBadge(record.match, settings);
    if (rankBadge) row.appendChild(rankBadge);

    // 1b. CAS 2025 + JCR 2024 badges (local personal SCI index)
    for (const sciNode of renderSciBadges(record.sci, settings)) {
      row.appendChild(sciNode);
    }

    // 1c. CCF 2025 High-Quality Chinese/Domestic Journal Tier (T1/T2/T3)
    const cnBadge = renderCnBadge(record.cn);
    if (cnBadge) row.appendChild(cnBadge);

    // 1d. Year-stamped CAS Warning Journal badge
    const warnBadge = renderWarningBadge(record.warning);
    if (warnBadge) row.appendChild(warnBadge);

    // 2. Code repository pill
    if (settings?.showCodeBadge !== false && Array.isArray(record.codeUrls) && record.codeUrls.length > 0) {
      const firstUrl = record.codeUrls[0];
      if (isSafeHttpUrl(firstUrl)) {
        const a = createEl('a', 'cs-v2-badge cs-v2-code', '</> Code');
        a.href = firstUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.title = `开源代码仓库：${firstUrl}`;
        row.appendChild(a);
      }
    }

    // 3. Visited tag (auto)
    if (settings?.showVisitedTag !== false && record.reading?.visited && !record.reading?.read) {
      const vis = createEl('span', 'cs-v2-badge cs-v2-visited', '已访问');
      vis.title = '你曾点开过这篇论文（可点右侧切换为“已读”）';
      row.appendChild(vis);
    }

    // 4. Manual Read toggle button (passes paperId, never stale record!)
    const isRead = Boolean(record.reading?.read);
    const readBtn = createEl('button', isRead ? 'cs-v2-btn cs-v2-btn-read' : 'cs-v2-btn', isRead ? '✓ 已读' : '○ 标已读');
    readBtn.type = 'button';
    readBtn.title = isRead ? '点击取消已读标记' : '手动标记为已读（跨站同步，永久留存）';
    const pid = record.paperId;
    readBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof onToggleRead === 'function') onToggleRead(pid);
    });
    row.appendChild(readBtn);

    // 5. Safe BibTeX copy button (DOI -> Crossref transform / arXiv -> offline / DBLP -> native link)
    const hasBibSource = Boolean(
      extractBareDoi(record.publishedDoi || record.doi || '') || record.arxivId || record.dblpKey
    );
    if (hasBibSource && typeof onCopyBibtex === 'function') {
      const bibBtn = createEl('button', 'cs-v2-btn', 'Bib');
      bibBtn.type = 'button';
      bibBtn.title = record.dblpKey && !record.doi
        ? '打开 DBLP 官方 BibTeX 页面'
        : '安全获取并复制标准 BibTeX（校验格式，剪贴板失活时弹出可复制框）';
      bibBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        onCopyBibtex(pid, bibBtn);
      });
      row.appendChild(bibBtn);
    }

    // 6. Copy canonical URL (never double-prefixes https://doi.org/)
    const targetUrl = canonicalPaperUrl(record);
    if (settings?.showCampusLinks !== false && targetUrl) {
      const copyBtn = createEl('button', 'cs-v2-btn', '复制链接');
      copyBtn.type = 'button';
      copyBtn.title = `复制规范链接（方便粘贴至校园 WebVPN 跳转）：${targetUrl}`;
      copyBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof onCopyUrl === 'function') onCopyUrl(targetUrl, copyBtn);
      });
      row.appendChild(copyBtn);
    }
  }

  function mountOrUpdateTranslation(record, zhText, visible) {
    const anchor = record.badgeAnchor;
    if (!anchor || !anchor.isConnected || !anchor.parentElement) return;
    const parent = anchor.parentElement;

    // P1-3 FIX: Always remove stale translation nodes belonging to a DIFFERENT paperId on recycled cards!
    const existingAll = parent.querySelectorAll(':scope > .cs-v2-zh[data-cs-owned="1"]');
    let zhEl = null;
    for (const el of existingAll) {
      if (el.getAttribute('data-cs-zh-for') === record.paperId) {
        zhEl = el;
      } else {
        el.remove();
      }
    }

    if (!zhText) {
      if (zhEl) zhEl.hidden = true;
      return;
    }

    if (!zhEl) {
      zhEl = createEl('div', 'cs-v2-zh');
      zhEl.setAttribute('data-cs-zh-for', record.paperId);
      // Place directly beneath the English title as a bilingual sub-headline (above the badge row)
      anchor.insertAdjacentElement('afterend', zhEl);
    }
    zhEl.textContent = zhText;
    zhEl.hidden = !visible;
  }

  function matchesFilter(rec, filterState) {
    if (!filterState) return true;
    const rankFilter = filterState.rank || 'all';
    if (rankFilter === 'A') {
      if (rec.match?.status !== 'confirmed' || rec.match?.rank !== 'A') return false;
    } else if (rankFilter === 'AB') {
      if (rec.match?.status !== 'confirmed' || (rec.match?.rank !== 'A' && rec.match?.rank !== 'B')) {
        return false;
      }
    } else if (rankFilter === 'ABC') {
      if (rec.match?.status !== 'confirmed') return false;
    } else if (rankFilter === 'cas1') {
      if (rec.sci?.casTier !== 1) return false;
    } else if (rankFilter === 'cnT1') {
      if (rec.cn?.tier !== 'T1') return false;
    } else if (rankFilter === 'review') {
      if (rec.match?.status !== 'probable' && rec.match?.status !== 'ambiguous') return false;
    }

    if (filterState.hideRead && rec.reading?.read) return false;
    if (filterState.onlyCode && (!rec.codeUrls || rec.codeUrls.length === 0)) return false;
    return true;
  }

  NS.Badges = {
    mountOrUpdateRow,
    mountOrUpdateTranslation,
    matchesFilter,
    buildRankTooltip,
    buildSciTooltip,
    canonicalPaperUrl,
    extractBareDoi,
  };
})();
