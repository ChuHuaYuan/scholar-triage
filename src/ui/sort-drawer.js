/**
 * Isolated Shadow DOM standalone Sort & Filter Drawer (hardened against Astra P2-2):
 * - Renders purely from extracted PaperRecord[] in memory — NEVER moves host DOM nodes.
 * - Single-dimension stable sorting (default / CCF rank / year / citations).
 * - Syncs `translateOn` toggle state (hiding drawer translations when toggled off).
 * - Preserves list scroll position across incremental updates.
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  const DRAWER_CSS = `
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      z-index: 2147483645;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    * { box-sizing: border-box; }
    .backdrop {
      position: fixed;
      inset: 0;
      background: rgba(28, 25, 23, 0.26);
      opacity: 0;
      pointer-events: none;
      transition: opacity 180ms ease;
    }
    .backdrop.open {
      opacity: 1;
      pointer-events: auto;
    }
    .panel {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      width: min(490px, 94vw);
      background: #faf8f4;
      color: #1c1917;
      border-left: 1px solid #e4dfd6;
      box-shadow: -10px 0 32px rgba(28, 25, 23, 0.16);
      transform: translateX(102%);
      transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
      display: flex;
      flex-direction: column;
      pointer-events: auto;
    }
    .panel.open {
      transform: translateX(0);
    }
    .header {
      padding: 14px 16px 10px;
      border-bottom: 1px solid #e7e2d9;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .title { font-size: 14px; font-weight: 700; color: #1c1917; }
    .sub { font-size: 11.5px; color: #78716c; margin-top: 2px; }
    .close-btn {
      all: unset;
      cursor: pointer;
      width: 28px;
      height: 28px;
      border-radius: 8px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #57534e;
      font-size: 16px;
    }
    .close-btn:hover { background: #ede8df; color: #1c1917; }
    .controls {
      padding: 10px 16px;
      border-bottom: 1px solid #e7e2d9;
      display: flex;
      flex-direction: column;
      gap: 8px;
      background: #f5f1e9;
    }
    .ctrl-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .ctrl-label { font-size: 11px; color: #78716c; font-weight: 600; min-width: 34px; }
    .pill {
      all: unset;
      cursor: pointer;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 11.5px;
      border: 1px solid #ddd6ca;
      background: #faf8f4;
      color: #44403c;
      transition: all 120ms ease;
    }
    .pill:hover { background: #ede8df; }
    .pill.active { background: #1c1917; color: #faf8f4; border-color: #1c1917; font-weight: 600; }
    .list {
      flex: 1;
      overflow-y: auto;
      padding: 12px 14px 20px;
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .empty { text-align: center; padding: 36px 16px; color: #78716c; font-size: 13px; }
    .card {
      background: #ffffff;
      border: 1px solid #e7e2d9;
      border-radius: 10px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 5px;
      transition: border-color 120ms ease;
    }
    .card:hover { border-color: #cfc6b8; }
    .card.is-read { opacity: 0.68; }
    .meta-top { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 11px; color: #78716c; }
    .idx { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #a8a29e; font-size: 10.5px; }
    .tag { padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; border: 1px solid transparent; }
    .tag-A { background: #fdf2f2; color: #b42318; border-color: #f4c7c3; }
    .tag-B { background: #eef4ff; color: #1d4ed8; border-color: #c7d7fe; }
    .tag-C { background: #ecfdf3; color: #067647; border-color: #abefc6; }
    .tag-probable { background: #fff8eb; color: #9a5800; border: 1px dashed #e6b86a; font-weight: 500; }
    .tag-nonmain { background: #f3f4f6; color: #4b5563; border: 1px dashed #cbd5e1; font-weight: 500; }
    .tag-ambiguous { background: #fef9c3; color: #854d0e; border: 1px dashed #eab308; font-weight: 500; }
    .tag-unknown { background: #f4f4f5; color: #71717a; border-color: #e4e4e7; font-weight: 500; }
    .tag-cas1 { background: #ecfdf5; color: #065f46; border-color: #34d399; }
    .tag-cas2 { background: #f0f9ff; color: #075985; border-color: #bae6fd; }
    .tag-cas3 { background: #f5f5f4; color: #57534e; border-color: #d6d3d1; font-weight: 500; }
    .tag-jcr { background: #f5f3ff; color: #5b21b6; border-color: #ddd6fe; font-weight: 500; }
    .tag-cn { background: #fff1f2; color: #9f1239; border-color: #fecdd3; }
    .tag-warn { background: #fef2f2; color: #991b1b; border-color: #f87171; font-weight: 700; }
    .paper-link { color: #1c1917; text-decoration: none; font-size: 13px; font-weight: 600; line-height: 1.4; }
    .paper-link:hover { color: #b45309; text-decoration: underline; }
    .paper-zh {
      font-size: 12.5px;
      font-weight: 500;
      color: #0e6377;
      line-height: 1.45;
      padding-left: 7px;
      border-left: 2px solid #0e7490;
    }
    .venue-line { font-size: 11.5px; color: #78716c; line-height: 1.35; }
    .actions { display: flex; align-items: center; gap: 6px; margin-top: 2px; flex-wrap: wrap; }
    .act-btn {
      all: unset;
      cursor: pointer;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 11px;
      border: 1px solid #e2dcd2;
      background: #faf8f4;
      color: #57534e;
    }
    .act-btn:hover { background: #ede8df; color: #1c1917; }
    .act-btn.read-on { background: #e8f5ee; border-color: #9dd4b5; color: #0f6a3c; font-weight: 600; }
    .act-link {
      text-decoration: none;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 11px;
      border: 1px solid #bbf7d0;
      background: #f0fdf4;
      color: #166534;
      font-weight: 500;
    }
    @media (prefers-color-scheme: dark) {
      .panel { background: #1c1e22; color: #f4f4f5; border-color: #343841; }
      .header, .controls { border-color: #343841; }
      .controls { background: #23262c; }
      .title, .paper-link { color: #f4f4f5; }
      .paper-link:hover { color: #fbbf24; }
      .card { background: #252830; border-color: #363b45; }
      .card:hover { border-color: #525866; }
      .pill, .act-btn { background: #2b2f38; border-color: #404654; color: #d4d4d8; }
      .pill:hover, .act-btn:hover { background: #363b47; color: #fff; }
      .pill.active { background: #f4f4f5; color: #18181b; border-color: #f4f4f5; }
      .close-btn { color: #a1a1aa; }
      .close-btn:hover { background: #32363f; color: #fff; }
      .paper-zh { color: #5eead4; border-left-color: #2dd4bf; }
      .venue-line, .sub, .meta-top { color: #a1a1aa; }
      .tag-A { background: rgba(180, 35, 24, 0.25); color: #fda29b; border-color: rgba(240, 68, 56, 0.45); }
      .tag-B { background: rgba(29, 78, 216, 0.25); color: #93c5fd; border-color: rgba(96, 165, 250, 0.45); }
      .tag-C { background: rgba(6, 118, 71, 0.25); color: #6ee7b7; border-color: rgba(52, 211, 153, 0.45); }
      .tag-probable { background: rgba(217, 119, 6, 0.2); color: #fcd34d; border-color: rgba(251, 191, 36, 0.45); }
      .tag-nonmain { background: rgba(100, 116, 139, 0.24); color: #cbd5e1; border-color: rgba(148, 163, 184, 0.4); }
      .tag-ambiguous { background: rgba(202, 138, 4, 0.24); color: #fde047; border-color: rgba(250, 204, 21, 0.45); }
      .tag-unknown { background: #31353e; color: #a1a1aa; border-color: #424753; }
      .tag-cas1 { background: rgba(5, 150, 105, 0.24); color: #6ee7b7; border-color: rgba(52, 211, 153, 0.55); }
      .tag-cas2 { background: rgba(2, 132, 199, 0.2); color: #7dd3fc; border-color: rgba(56, 189, 248, 0.45); }
      .tag-cas3 { background: rgba(120, 113, 108, 0.2); color: #d6d3d1; border-color: rgba(168, 162, 158, 0.35); }
      .tag-jcr { background: rgba(124, 58, 237, 0.2); color: #c4b5fd; border-color: rgba(167, 139, 250, 0.45); }
      .tag-cn { background: rgba(159, 18, 57, 0.25); color: #fda4af; border-color: rgba(251, 113, 133, 0.5); }
      .tag-warn { background: rgba(153, 27, 27, 0.32); color: #fca5a5; border-color: #ef4444; }
      .act-btn.read-on { background: rgba(16, 185, 129, 0.2); border-color: rgba(52, 211, 153, 0.45); color: #6ee7b7; }
    }
  `;

  function ccfRankKey(match) {
    if (!match) return 90;
    if (match.status === 'confirmed') {
      if (match.rank === 'A') return 1;
      if (match.rank === 'B') return 2;
      if (match.rank === 'C') return 3;
    }
    if (match.status === 'probable' && !match.nonMainTrack) return 10;
    if (match.status === 'ambiguous') return 20;
    if (match.nonMainTrack) return 30;
    return 90;
  }

  function casTierKey(sci) {
    if (!sci || !sci.casTier) return 90;
    if (sci.casTier === 1 && sci.isTop) return 1;
    if (sci.casTier === 1) return 2;
    if (sci.casTier === 2) return 3;
    if (sci.casTier === 3) return 4;
    if (sci.casTier === 4) return 5;
    return 90;
  }

  function stableSortRecords(records, sortBy) {
    const arr = [...records];
    if (sortBy === 'default') {
      return arr.sort((a, b) => a.orderIndex - b.orderIndex);
    }
    if (sortBy === 'ccf') {
      return arr.sort((a, b) => {
        const diff = ccfRankKey(a.match) - ccfRankKey(b.match);
        return diff !== 0 ? diff : a.orderIndex - b.orderIndex;
      });
    }
    if (sortBy === 'cas') {
      return arr.sort((a, b) => {
        const diff = casTierKey(a.sci) - casTierKey(b.sci);
        return diff !== 0 ? diff : a.orderIndex - b.orderIndex;
      });
    }
    if (sortBy === 'year') {
      return arr.sort((a, b) => {
        const ay = Number.isFinite(a.year) ? a.year : -1;
        const by = Number.isFinite(b.year) ? b.year : -1;
        if (by !== ay) return by - ay;
        return a.orderIndex - b.orderIndex;
      });
    }
    if (sortBy === 'citations') {
      return arr.sort((a, b) => {
        const ac = Number.isFinite(a.citations) ? a.citations : -1;
        const bc = Number.isFinite(b.citations) ? b.citations : -1;
        if (bc !== ac) return bc - ac;
        return a.orderIndex - b.orderIndex;
      });
    }
    return arr;
  }

  function createSortDrawer(handlers) {
    const host = document.createElement('div');
    host.setAttribute('data-cs-owned', '1');
    host.id = 'scholar-triage-drawer-host';
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = DRAWER_CSS;
    shadow.appendChild(style);

    const backdrop = document.createElement('div');
    backdrop.className = 'backdrop';
    shadow.appendChild(backdrop);

    const panel = document.createElement('aside');
    panel.className = 'panel';
    panel.setAttribute('aria-label', 'ScholarTriage 独立排序与筛选抽屉');
    shadow.appendChild(panel);

    let isOpen = false;
    let keyAttached = false;
    let sortBy = 'ccf';
    let filter = { rank: 'all', hideRead: false, onlyCode: false };
    let records = [];
    let translations = new Map();
    let translateVisible = false;
    let site = '';
    let settings = {};

    backdrop.addEventListener('click', () => close());

    function onKeyDown(ev) {
      if (ev.key === 'Escape' && isOpen) close();
    }

    function open() {
      isOpen = true;
      if (!host.isConnected && document.documentElement) {
        document.documentElement.appendChild(host);
      }
      if (!keyAttached) {
        document.addEventListener('keydown', onKeyDown);
        keyAttached = true;
      }
      render();
      requestAnimationFrame(() => {
        backdrop.classList.add('open');
        panel.classList.add('open');
      });
    }

    function close() {
      isOpen = false;
      backdrop.classList.remove('open');
      panel.classList.remove('open');
      if (keyAttached) {
        document.removeEventListener('keydown', onKeyDown);
        keyAttached = false;
      }
    }

    function mkPill(text, active, onClick) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = active ? 'pill active' : 'pill';
      b.textContent = text;
      b.addEventListener('click', onClick);
      return b;
    }

    function render() {
      if (!isOpen) return;

      // P2-2 FIX: Preserve scroll offset across updates
      const prevList = panel.querySelector('.list');
      const savedScrollTop = prevList ? prevList.scrollTop : 0;

      while (panel.firstChild) panel.removeChild(panel.firstChild);

      const filtered = records.filter((r) => NS.Badges.matchesFilter(r, filter));
      const sorted = stableSortRecords(filtered, sortBy);

      const header = document.createElement('div');
      header.className = 'header';
      const titleBox = document.createElement('div');
      const hTitle = document.createElement('div');
      hTitle.className = 'title';
      hTitle.textContent = `独立排序与挑货抽屉 (${sorted.length} / ${records.length})`;
      const hSub = document.createElement('div');
      hSub.className = 'sub';
      hSub.textContent = '单维度稳定排序 · 零改动原网页 DOM 结构';
      titleBox.appendChild(hTitle);
      titleBox.appendChild(hSub);
      header.appendChild(titleBox);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'close-btn';
      closeBtn.textContent = '✕';
      closeBtn.title = '关闭抽屉 (Esc)';
      closeBtn.addEventListener('click', () => close());
      header.appendChild(closeBtn);
      panel.appendChild(header);

      const controls = document.createElement('div');
      controls.className = 'controls';

      const sortRow = document.createElement('div');
      sortRow.className = 'ctrl-row';
      const sLbl = document.createElement('span');
      sLbl.className = 'ctrl-label';
      sLbl.textContent = '排序';
      sortRow.appendChild(sLbl);
      for (const [id, lbl] of [
        ['default', '原站默认'],
        ['ccf', 'CCF 等级'],
        ['cas', '中科院分区'],
        ['year', '年份最新'],
        ['citations', '引用最高'],
      ]) {
        sortRow.appendChild(
          mkPill(lbl, sortBy === id, () => {
            sortBy = id;
            render();
          })
        );
      }
      controls.appendChild(sortRow);

      const filterRow = document.createElement('div');
      filterRow.className = 'ctrl-row';
      const fLbl = document.createElement('span');
      fLbl.className = 'ctrl-label';
      fLbl.textContent = '筛选';
      filterRow.appendChild(fLbl);
      for (const [id, lbl] of [
        ['all', '全部'],
        ['A', '确认 A'],
        ['AB', '确认 A+B'],
        ['cas1', '中科院 1区'],
        ['ABC', '全部 CCF'],
        ['review', '待核/多义'],
      ]) {
        filterRow.appendChild(
          mkPill(lbl, filter.rank === id, () => {
            filter = { ...filter, rank: id };
            render();
          })
        );
      }
      filterRow.appendChild(
        mkPill('藏已读', filter.hideRead, () => {
          filter = { ...filter, hideRead: !filter.hideRead };
          render();
        })
      );
      if (site === 'arxiv') {
        filterRow.appendChild(
          mkPill('仅看有代码', filter.onlyCode, () => {
            filter = { ...filter, onlyCode: !filter.onlyCode };
            render();
          })
        );
      }
      controls.appendChild(filterRow);
      panel.appendChild(controls);

      const list = document.createElement('div');
      list.className = 'list';
      if (sorted.length === 0) {
        const emp = document.createElement('div');
        emp.className = 'empty';
        emp.textContent = '当前筛选条件下没有命中论文（尝试切回“全部”或查看“待核/多义”）';
        list.appendChild(emp);
      } else {
        for (const rec of sorted) {
          const card = document.createElement('article');
          card.className = rec.reading?.read ? 'card is-read' : 'card';

          const metaTop = document.createElement('div');
          metaTop.className = 'meta-top';

          const idx = document.createElement('span');
          idx.className = 'idx';
          idx.textContent = `#${rec.orderIndex + 1}`;
          metaTop.appendChild(idx);

          // P2-10 FIX: Respect user display settings inside drawer identically to inline badges!
          const m = rec.match;
          const showCcfTag =
            m &&
            m.status !== 'unknown' &&
            !(m.status === 'probable' && settings?.showProbableBadges === false) &&
            !(m.status === 'ambiguous' && settings?.showAmbiguousBadges === false);
          if (showCcfTag) {
            const tag = document.createElement('span');
            if (m.status === 'confirmed' && m.rank) {
              tag.className = `tag tag-${m.rank}`;
              tag.textContent = m.displayLabel || `CCF-${m.rank}`;
            } else if (m.nonMainTrack) {
              tag.className = 'tag tag-nonmain';
              tag.textContent = m.displayLabel;
            } else if (m.status === 'ambiguous') {
              tag.className = 'tag tag-ambiguous';
              tag.textContent = m.displayLabel;
            } else {
              tag.className = 'tag tag-probable';
              tag.textContent = m.displayLabel;
            }
            tag.title = NS.Badges.buildRankTooltip(m);
            metaTop.appendChild(tag);
          }

          const showSci = Boolean(rec.sci && settings?.showSciBadges !== false);
          if (showSci) {
            const tip = NS.Badges.buildSciTooltip(rec.sci);
            if (rec.sci.casTier) {
              const ct = document.createElement('span');
              ct.className =
                rec.sci.casTier === 1
                  ? 'tag tag-cas1'
                  : rec.sci.casTier === 2
                    ? 'tag tag-cas2'
                    : 'tag tag-cas3';
              ct.textContent = `中科院${rec.sci.casTier}区${rec.sci.isTop ? ' Top' : ''}`;
              ct.title = tip;
              metaTop.appendChild(ct);
            }
            if (rec.sci.jcrQuartile || (settings?.showJcrIf !== false && rec.sci.jcrIf !== null)) {
              const jp = [];
              if (rec.sci.jcrQuartile) jp.push(`JCR24 ${rec.sci.jcrQuartile}`);
              if (settings?.showJcrIf !== false && rec.sci.jcrIf !== null) {
                jp.push(`IF ${rec.sci.jcrIfLt ? '<' : ''}${rec.sci.jcrIf}`);
              }
              if (jp.length > 0) {
                const jt = document.createElement('span');
                jt.className = 'tag tag-jcr';
                jt.textContent = jp.join(' · ');
                jt.title = tip;
                metaTop.appendChild(jt);
              }
            }
          }

          if (rec.cn && rec.cn.tier) {
            const cnt = document.createElement('span');
            cnt.className = 'tag tag-cn';
            cnt.textContent = rec.cn.displayLabel || `CCF高质量 ${rec.cn.tier}`;
            cnt.title = rec.cn.reason || '';
            metaTop.appendChild(cnt);
          }

          if (rec.warning) {
            const wt = document.createElement('span');
            wt.className = 'tag tag-warn';
            wt.textContent = rec.warning.displayLabel;
            wt.title = `${rec.warning.name} (${rec.warning.year}年预警：${rec.warning.reason})`;
            metaTop.appendChild(wt);
          }

          if (!showCcfTag && !showSci && !rec.cn && !rec.warning) {
            const uTag = document.createElement('span');
            uTag.className = 'tag tag-unknown';
            uTag.textContent = '未识别';
            metaTop.appendChild(uTag);
          }

          if (Number.isFinite(rec.year)) {
            const yr = document.createElement('span');
            yr.textContent = String(rec.year);
            metaTop.appendChild(yr);
          }
          if (Number.isFinite(rec.citations)) {
            const ct = document.createElement('span');
            ct.textContent = `引用 ${rec.citations}`;
            metaTop.appendChild(ct);
          }
          if (settings?.showVisitedTag !== false && rec.reading?.visited && !rec.reading?.read) {
            const vis = document.createElement('span');
            vis.textContent = '· 已访问';
            metaTop.appendChild(vis);
          }
          card.appendChild(metaTop);

          const pid = rec.paperId;
          if (rec.url && /^https?:\/\//i.test(rec.url)) {
            const a = document.createElement('a');
            a.className = 'paper-link';
            a.href = rec.url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = rec.title || '(无标题)';
            a.addEventListener('click', () => handlers.onMarkVisited(pid));
            card.appendChild(a);
          } else {
            const tDiv = document.createElement('div');
            tDiv.className = 'paper-link';
            tDiv.textContent = rec.title || '(无标题)';
            card.appendChild(tDiv);
          }

          // P2-2 FIX: Respect translateVisible toggle inside drawer too!
          const zh = translateVisible ? translations.get(pid) : null;
          if (zh) {
            const zhDiv = document.createElement('div');
            zhDiv.className = 'paper-zh';
            zhDiv.textContent = zh;
            card.appendChild(zhDiv);
          }

          if (rec.venueDisplay) {
            const vDiv = document.createElement('div');
            vDiv.className = 'venue-line';
            vDiv.textContent = rec.venueDisplay;
            card.appendChild(vDiv);
          }

          const actions = document.createElement('div');
          actions.className = 'actions';

          const locBtn = document.createElement('button');
          locBtn.type = 'button';
          locBtn.className = 'act-btn';
          locBtn.textContent = '定位原卡片';
          locBtn.addEventListener('click', () => {
            close();
            handlers.onLocateCard(pid);
          });
          actions.appendChild(locBtn);

          const isRead = Boolean(rec.reading?.read);
          const readBtn = document.createElement('button');
          readBtn.type = 'button';
          readBtn.className = isRead ? 'act-btn read-on' : 'act-btn';
          readBtn.textContent = isRead ? '✓ 已读' : '○ 标已读';
          readBtn.addEventListener('click', () => handlers.onToggleRead(pid));
          actions.appendChild(readBtn);

          if (settings?.showCodeBadge !== false && Array.isArray(rec.codeUrls) && rec.codeUrls.length > 0 && /^https?:\/\//i.test(rec.codeUrls[0])) {
            const codeA = document.createElement('a');
            codeA.className = 'act-link';
            codeA.href = rec.codeUrls[0];
            codeA.target = '_blank';
            codeA.rel = 'noopener noreferrer';
            codeA.textContent = '</> Code';
            actions.appendChild(codeA);
          }

          card.appendChild(actions);
          list.appendChild(card);
        }
      }
      panel.appendChild(list);
      list.scrollTop = savedScrollTop;
    }

    function updateData(nextRecords, nextTranslations, nextSite, nextTranslateVisible = false, nextSettings = null) {
      records = nextRecords || [];
      if (nextTranslations) translations = nextTranslations;
      if (nextSite) site = nextSite;
      translateVisible = Boolean(nextTranslateVisible);
      if (nextSettings && typeof nextSettings === 'object') settings = nextSettings;
      if (isOpen) render();
    }

    function destroy() {
      close();
      if (host.isConnected) host.remove();
    }

    return { open, close, updateData, destroy };
  }

  NS.SortDrawer = { createSortDrawer, stableSortRecords };
})();
