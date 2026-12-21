/**
 * Isolated Shadow DOM compact floating toolbar:
 * - Default docked at bottom-left (`bottom: 16px; left: 16px;`) — clear of search bars,
 *   user menus, and right-side PDF links across all 7 academic sites.
 * - Smoothly draggable anywhere via Pointer Events on the `⠿` brand grip (clamped to viewport,
 *   double-click grip resets to bottom-left).
 * - Popover, toast, and BibTeX modal auto-flip vertically & horizontally so they never clip off-screen.
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  const TOOLBAR_CSS = `
    :host {
      all: initial;
      position: fixed;
      left: 16px;
      bottom: 16px;
      z-index: 2147483640;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    * { box-sizing: border-box; }
    .bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 10px;
      border-radius: 12px;
      background: rgba(250, 248, 244, 0.96);
      color: #1c1917;
      border: 1px solid #e4dfd6;
      box-shadow: 0 6px 22px rgba(28, 25, 23, 0.14);
      backdrop-filter: blur(8px);
      font-size: 12px;
      line-height: 1.3;
      max-width: calc(100vw - 32px);
      flex-wrap: wrap;
    }
    .brand {
      font-weight: 700;
      font-size: 12px;
      color: #292524;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding-right: 6px;
      border-right: 1px solid #e4dfd6;
      user-select: none;
      cursor: grab;
      touch-action: none;
    }
    .brand:active {
      cursor: grabbing;
    }
    .grip {
      color: #a8a29e;
      font-size: 12px;
      letter-spacing: -1px;
      margin-right: 1px;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #c2410c;
      display: inline-block;
    }
    .stats {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      color: #57534e;
      font-size: 11.5px;
      padding-right: 4px;
      border-right: 1px solid #e4dfd6;
    }
    .stat-a { color: #b42318; font-weight: 700; }
    .stat-b { color: #1d4ed8; font-weight: 600; }
    .stat-c { color: #067647; font-weight: 600; }
    .stat-sci { color: #047857; font-weight: 700; }
    .stat-u { color: #78716c; }
    .enrich-tag {
      font-size: 11px;
      color: #9a5800;
      padding: 1px 6px;
      border-radius: 999px;
      background: #fff8eb;
      border: 1px solid #f5d08a;
    }
    .group {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    button {
      all: unset;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 3px 8px;
      border-radius: 8px;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      color: #44403c;
      background: transparent;
      border: 1px solid transparent;
      transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
      white-space: nowrap;
    }
    button:hover {
      background: #f0ece4;
      color: #1c1917;
    }
    button.active {
      background: #1c1917;
      color: #faf8f4;
      border-color: #1c1917;
    }
    button.primary {
      background: #fff3e6;
      color: #9a3412;
      border-color: #fed7aa;
      font-weight: 600;
    }
    button.primary:hover {
      background: #ffedd5;
    }
    .campus-wrap {
      position: relative;
      display: inline-flex;
    }
    .popover {
      position: absolute;
      bottom: calc(100% + 10px);
      left: 0;
      width: 248px;
      padding: 10px;
      border-radius: 10px;
      background: #faf8f4;
      border: 1px solid #e4dfd6;
      box-shadow: 0 10px 28px rgba(28, 25, 23, 0.16);
      display: flex;
      flex-direction: column;
      gap: 6px;
      z-index: 10;
    }
    .popover.open-down {
      bottom: auto;
      top: calc(100% + 10px);
    }
    .popover.align-right {
      left: auto;
      right: 0;
    }
    .popover[hidden] { display: none; }
    .pop-title {
      font-size: 11.5px;
      font-weight: 700;
      color: #292524;
      margin-bottom: 2px;
    }
    .pop-link {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 8px;
      border-radius: 7px;
      text-decoration: none;
      color: #292524;
      background: #f3efe7;
      font-size: 11.5px;
      cursor: pointer;
      border: none;
      width: 100%;
      text-align: left;
    }
    .pop-link:hover { background: #e8e2d5; }
    .pop-note {
      font-size: 10.5px;
      color: #78716c;
      line-height: 1.4;
      padding-top: 2px;
    }
    .toast {
      position: fixed;
      left: 16px;
      bottom: 64px;
      padding: 7px 12px;
      border-radius: 9px;
      background: #1c1917;
      color: #faf8f4;
      font-size: 12px;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.22);
      max-width: 360px;
      line-height: 1.4;
    }
    .toast[hidden] { display: none; }
    .bib-modal {
      position: fixed;
      left: 16px;
      bottom: 66px;
      width: min(460px, calc(100vw - 32px));
      padding: 12px 14px;
      border-radius: 12px;
      background: #faf8f4;
      color: #1c1917;
      border: 1px solid #d6cfc3;
      box-shadow: 0 12px 32px rgba(28, 25, 23, 0.22);
      display: flex;
      flex-direction: column;
      gap: 8px;
      z-index: 20;
    }
    .bib-modal[hidden] { display: none; }
    .bib-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12.5px;
      font-weight: 700;
    }
    .bib-text {
      width: 100%;
      height: 150px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
      line-height: 1.4;
      padding: 8px;
      border-radius: 8px;
      border: 1px solid #ddd6ca;
      background: #ffffff;
      color: #1c1917;
      resize: vertical;
    }
    .bib-actions {
      display: flex;
      justify-content: flex-end;
      gap: 6px;
    }
    .collapsed {
      padding: 4px 8px;
      border-radius: 999px;
      gap: 4px;
    }
    .collapsed .brand {
      border-right: none;
      padding-right: 2px;
    }
    @media (prefers-color-scheme: dark) {
      .bar, .popover {
        background: rgba(30, 32, 36, 0.96);
        color: #f4f4f5;
        border-color: #3a3e47;
      }
      .brand { color: #f4f4f5; border-color: #3a3e47; }
      .grip { color: #71717a; }
      .stats { color: #a1a1aa; border-color: #3a3e47; }
      .stat-a { color: #fda29b; }
      .stat-b { color: #93c5fd; }
      .stat-c { color: #6ee7b7; }
      .stat-sci { color: #34d399; }
      .enrich-tag { background: rgba(217, 119, 6, 0.2); color: #fcd34d; border-color: rgba(251, 191, 36, 0.4); }
      button { color: #d4d4d8; }
      button:hover { background: #2e323a; color: #fff; }
      button.active { background: #f4f4f5; color: #18181b; border-color: #f4f4f5; }
      button.primary { background: rgba(234, 88, 12, 0.2); color: #fdba74; border-color: rgba(251, 146, 60, 0.45); }
      .pop-title { color: #f4f4f5; }
      .pop-link { background: #282c34; color: #e4e4e7; }
      .pop-link:hover { background: #343944; }
      .pop-note { color: #a1a1aa; }
      .toast { background: #f4f4f5; color: #18181b; }
      .bib-modal { background: #1e2024; color: #f4f4f5; border-color: #3a3e47; }
      .bib-text { background: #16181b; color: #e4e4e7; border-color: #3a3e47; }
    }
  `;

  function createToolbar(handlers) {
    const host = document.createElement('div');
    host.setAttribute('data-cs-owned', '1');
    host.id = 'scholar-triage-toolbar-host';
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = TOOLBAR_CSS;
    shadow.appendChild(style);

    const bar = document.createElement('div');
    bar.className = 'bar';
    shadow.appendChild(bar);

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.hidden = true;
    shadow.appendChild(toast);

    const bibModal = document.createElement('div');
    bibModal.className = 'bib-modal';
    bibModal.hidden = true;
    shadow.appendChild(bibModal);

    let toastTimer = null;
    let collapsed = false;
    let campusOpen = false;
    let customPos = null; // { left, top } once dragged by user; null = docked bottom-left
    let resizeAttached = false;
    let isDragging = false;
    let pendingRenderAfterDrag = false;
    let currentState = {
      stats: { total: 0, A: 0, B: 0, C: 0, cas1: 0, sci: 0, cnT1: 0, cn: 0, warn: 0, review: 0, unknown: 0 },
      filter: { rank: 'all', hideRead: false },
      translateOn: false,
      translateLabel: '译',
      enrichLabel: '',
      site: '',
      settings: {},
    };

    function applyPosition() {
      if (!customPos) {
        host.style.left = '16px';
        host.style.bottom = '16px';
        host.style.top = 'auto';
        host.style.right = 'auto';
        return;
      }
      const rect = host.getBoundingClientRect();
      const w = rect.width || 220;
      const h = rect.height || 38;
      const maxLeft = Math.max(8, window.innerWidth - w - 8);
      const maxTop = Math.max(8, window.innerHeight - h - 8);
      customPos.left = Math.max(8, Math.min(customPos.left, maxLeft));
      customPos.top = Math.max(8, Math.min(customPos.top, maxTop));
      host.style.left = `${customPos.left}px`;
      host.style.top = `${customPos.top}px`;
      host.style.bottom = 'auto';
      host.style.right = 'auto';
    }

    function resetPosition() {
      customPos = null;
      applyPosition();
      showToast('工具栏已复位到左下角', 1800);
    }

    function onWindowResize() {
      if (customPos) applyPosition();
    }

    function bindDragHandle(el) {
      let startX = 0;
      let startY = 0;
      let originLeft = 0;
      let originTop = 0;

      el.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        const rect = host.getBoundingClientRect();
        isDragging = true;
        startX = ev.clientX;
        startY = ev.clientY;
        originLeft = rect.left;
        originTop = rect.top;
        el.setPointerCapture?.(ev.pointerId);
        ev.preventDefault();
      });

      el.addEventListener('pointermove', (ev) => {
        if (!isDragging) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!customPos && Math.abs(dx) + Math.abs(dy) < 4) return;
        customPos = { left: originLeft + dx, top: originTop + dy };
        applyPosition();
      });

      const endDrag = (ev) => {
        if (!isDragging) return;
        isDragging = false;
        try {
          el.releasePointerCapture?.(ev.pointerId);
        } catch {
          // ignore
        }
        if (pendingRenderAfterDrag) {
          pendingRenderAfterDrag = false;
          render();
        }
      };
      el.addEventListener('pointerup', endDrag);
      el.addEventListener('pointercancel', endDrag);

      el.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        resetPosition();
      });
    }

    // P2-9 FIX: Persistent brand grip element bound once (never destroyed mid-drag!)
    const brandGripEl = document.createElement('span');
    brandGripEl.className = 'brand';
    brandGripEl.title = '按住拖动工具栏位置 · 双击复位左下角';
    const gripIcon = document.createElement('span');
    gripIcon.className = 'grip';
    gripIcon.textContent = '⠿';
    const gripDot = document.createElement('span');
    gripDot.className = 'dot';
    const gripLabel = document.createElement('span');
    brandGripEl.appendChild(gripIcon);
    brandGripEl.appendChild(gripDot);
    brandGripEl.appendChild(gripLabel);
    bindDragHandle(brandGripEl);

    function showToast(msg, ms = 3200) {
      toast.textContent = String(msg || '');
      toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toast.hidden = true;
      }, ms);
    }

    function mkBtn(label, cls, title, onClick) {
      const b = document.createElement('button');
      b.type = 'button';
      if (cls) b.className = cls;
      b.textContent = label;
      if (title) b.title = title;
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onClick(ev);
      });
      return b;
    }

    function showBibtexModal(bibtex, title = '') {
      while (bibModal.firstChild) bibModal.removeChild(bibModal.firstChild);
      const head = document.createElement('div');
      head.className = 'bib-head';
      const hTxt = document.createElement('span');
      hTxt.textContent = title ? `BibTeX · ${title.slice(0, 34)}` : 'BibTeX';
      head.appendChild(hTxt);
      head.appendChild(
        mkBtn('✕', '', '关闭', () => {
          bibModal.hidden = true;
        })
      );
      bibModal.appendChild(head);

      const ta = document.createElement('textarea');
      ta.className = 'bib-text';
      ta.readOnly = true;
      ta.value = bibtex;
      bibModal.appendChild(ta);

      const acts = document.createElement('div');
      acts.className = 'bib-actions';
      acts.appendChild(
        mkBtn('一键复制', 'primary', '复制 BibTeX 到剪贴板', async () => {
          try {
            await navigator.clipboard.writeText(bibtex);
            showToast('BibTeX 已复制到剪贴板 ✓');
            bibModal.hidden = true;
          } catch {
            ta.select();
            showToast('请按 Ctrl+C 复制已选中的 BibTeX');
          }
        })
      );
      acts.appendChild(
        mkBtn('关闭', '', '', () => {
          bibModal.hidden = true;
        })
      );
      bibModal.appendChild(acts);
      bibModal.hidden = false;
      ta.focus();
      ta.select();
    }

    function getBrandGrip(text) {
      gripLabel.textContent = text || '';
      gripLabel.hidden = !text;
      return brandGripEl;
    }

    function render() {
      // P2-9 FIX: Never tear down DOM mid-drag (preserves pointer capture!)
      if (isDragging) {
        pendingRenderAfterDrag = true;
        return;
      }
      while (bar.firstChild) bar.removeChild(bar.firstChild);

      if (collapsed) {
        bar.className = 'bar collapsed';
        bar.appendChild(getBrandGrip(''));
        const { A, cas1, total } = currentState.stats;
        const summary = cas1 > 0 ? `Scholar · ${total}篇 (A:${A} 1区:${cas1})` : `Scholar · ${total}篇 (A:${A})`;
        const expandBtn = mkBtn(summary, 'primary', '展开 ScholarTriage 工具栏', () => {
          collapsed = false;
          render();
          if (customPos) requestAnimationFrame(applyPosition);
        });
        bar.appendChild(expandBtn);
        return;
      }

      bar.className = 'bar';
      bar.appendChild(getBrandGrip('Scholar'));

      const st = currentState.stats;
      const statsEl = document.createElement('span');
      statsEl.className = 'stats';
      statsEl.title = `本页共识别 ${st.total} 篇：CCF-A ${st.A}、B ${st.B}、C ${st.C}；中科院1区 ${st.cas1 || 0}（全部 SCI 命中 ${st.sci || 0}）；待核实/多义 ${st.review}；未命中 ${st.unknown}`;

      const addStat = (txt, cls) => {
        const sp = document.createElement('span');
        if (cls) sp.className = cls;
        sp.textContent = txt;
        statsEl.appendChild(sp);
      };

      const isCnki = currentState.site === 'cnki';
      if (isCnki) {
        if (st.cnT1 > 0 || st.cn > 0) addStat(`T1:${st.cnT1 || 0}`, 'stat-a');
        if (st.cn > 0) addStat(`高质量:${st.cn}`, 'stat-b');
      } else {
        addStat(`A:${st.A}`, 'stat-a');
        addStat(`B:${st.B}`, 'stat-b');
        addStat(`C:${st.C}`, 'stat-c');
        if (st.cas1 > 0 || st.sci > 0) addStat(`1区:${st.cas1}`, 'stat-sci');
      }
      if (st.warn > 0) addStat(`预警:${st.warn}`, 'stat-a');
      if (st.review > 0) addStat(`待核:${st.review}`, 'stat-u');
      addStat(`未识:${st.unknown}`, 'stat-u');
      bar.appendChild(statsEl);

      if (currentState.enrichLabel) {
        const enr = document.createElement('span');
        enr.className = 'enrich-tag';
        enr.textContent = currentState.enrichLabel;
        enr.title = '正在按需通过 CrossRef 礼貌池补全 Google Scholar 截断出处（30天本地缓存）';
        bar.appendChild(enr);
      }

      const fGroup = document.createElement('span');
      fGroup.className = 'group';
      const rf = currentState.filter.rank;
      fGroup.appendChild(
        mkBtn('全部', rf === 'all' ? 'active' : '', '显示全部结果', () =>
          handlers.onFilterChange({ ...currentState.filter, rank: 'all' })
        )
      );
      if (isCnki) {
        fGroup.appendChild(
          mkBtn('T1', rf === 'cnT1' ? 'active' : '', '仅高亮 CCF 计算领域高质量期刊 T1', () =>
            handlers.onFilterChange({ ...currentState.filter, rank: rf === 'cnT1' ? 'all' : 'cnT1' })
          )
        );
      } else {
        fGroup.appendChild(
          mkBtn('仅 A', rf === 'A' ? 'active' : '', '仅高亮已确认 CCF-A（不含待核实/Workshop）', () =>
            handlers.onFilterChange({ ...currentState.filter, rank: rf === 'A' ? 'all' : 'A' })
          )
        );
        fGroup.appendChild(
          mkBtn('A+B', rf === 'AB' ? 'active' : '', '仅高亮已确认 CCF-A 与 CCF-B', () =>
            handlers.onFilterChange({ ...currentState.filter, rank: rf === 'AB' ? 'all' : 'AB' })
          )
        );
        fGroup.appendChild(
          mkBtn('1区', rf === 'cas1' ? 'active' : '', '仅高亮中科院 2025 终版 1 区期刊', () =>
            handlers.onFilterChange({ ...currentState.filter, rank: rf === 'cas1' ? 'all' : 'cas1' })
          )
        );
      }
      fGroup.appendChild(
        mkBtn('藏已读', currentState.filter.hideRead ? 'active' : '', '淡化手动标记为“已读”的论文', () =>
          handlers.onFilterChange({
            ...currentState.filter,
            hideRead: !currentState.filter.hideRead,
          })
        )
      );
      bar.appendChild(fGroup);

      bar.appendChild(
        mkBtn('⇅ 排序抽屉', 'primary', '打开独立重排与筛选面板（绝不破坏原网页结构）', () =>
          handlers.onOpenDrawer()
        )
      );

      if (!isCnki) {
        bar.appendChild(
          mkBtn(
            currentState.translateLabel,
            currentState.translateOn ? 'active' : '',
            '使用 Edge 原生端侧本地翻译模型（离线、零标题外发）',
            () => handlers.onToggleTranslate()
          )
        );
      }

      if (currentState.settings?.showCampusLinks !== false) {
        const wrap = document.createElement('span');
        wrap.className = 'campus-wrap';
        const campusBtn = mkBtn('🏛 校园', campusOpen ? 'active' : '', '校园 WebVPN / CARSI 官方入口与复制规范链接', () => {
          campusOpen = !campusOpen;
          render();
        });
        wrap.appendChild(campusBtn);

        const pop = document.createElement('div');
        pop.className = 'popover';
        pop.hidden = !campusOpen;

        const pt = document.createElement('div');
        pt.className = 'pop-title';
        pt.textContent = '校园正版库官方入口';
        pop.appendChild(pt);

        const portalUrl = currentState.settings?.webvpnPortalUrl || '';
        if (portalUrl && /^https?:\/\//i.test(portalUrl)) {
          const webvpnA = document.createElement('a');
          webvpnA.className = 'pop-link';
          webvpnA.href = portalUrl;
          webvpnA.target = '_blank';
          webvpnA.rel = 'noopener noreferrer';
          webvpnA.textContent = '打开校园 WebVPN 官方门户 ↗';
          pop.appendChild(webvpnA);
        }

        const carsiA = document.createElement('a');
        carsiA.className = 'pop-link';
        carsiA.href = 'https://ieeexplore.ieee.org/Xplore/home.jsp';
        carsiA.target = '_blank';
        carsiA.rel = 'noopener noreferrer';
        carsiA.textContent = 'IEEE 机构登录 (CARSI / Institutional) ↗';
        pop.appendChild(carsiA);

        const copyPageBtn = document.createElement('button');
        copyPageBtn.type = 'button';
        copyPageBtn.className = 'pop-link';
        copyPageBtn.textContent = '复制当前页规范 URL';
        copyPageBtn.addEventListener('click', () => {
          handlers.onCopyCurrentUrl();
          campusOpen = false;
          render();
        });
        pop.appendChild(copyPageBtn);

        const note = document.createElement('div');
        note.className = 'pop-note';
        note.textContent = portalUrl
          ? '提示：在校外访问 IEEE / ACM 优先使用网站自带 Institutional Sign In (CARSI / Shibboleth) 登录所在高校；或复制 URL 贴入 WebVPN 快捷跳转。'
          : '提示：在校外访问 IEEE / ACM 可选网站自带 Institutional Sign In (CARSI / Shibboleth)；也可在扩展设置页填写本校官方 WebVPN 门户地址。';
        pop.appendChild(note);

        wrap.appendChild(pop);
        bar.appendChild(wrap);

        // P2-9 FIX: Position popover using actual trigger button rect (not host left edge!)
        if (campusOpen) {
          const positionPop = () => {
            const btnRect = campusBtn.getBoundingClientRect();
            const popW = pop.offsetWidth || 248;
            const popH = pop.offsetHeight || 220;
            const openDown = btnRect.top < popH + 16 && window.innerHeight - btnRect.bottom >= popH + 12;
            const alignRight = btnRect.left + popW + 8 > window.innerWidth && btnRect.right - popW >= 8;
            pop.classList.toggle('open-down', openDown);
            pop.classList.toggle('align-right', alignRight);
          };
          positionPop();
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(positionPop);
        }
      }

      bar.appendChild(
        mkBtn('−', '', '收起工具栏', () => {
          collapsed = true;
          campusOpen = false;
          render();
          if (customPos) requestAnimationFrame(applyPosition);
        })
      );
    }

    function update(partial) {
      currentState = { ...currentState, ...partial };
      render();
    }

    function mount() {
      if (!host.isConnected && document.documentElement) {
        document.documentElement.appendChild(host);
      }
      // P2-8 FIX: Symmetric resize listener lifecycle (re-attached on every mount after unmount!)
      if (!resizeAttached) {
        window.addEventListener('resize', onWindowResize);
        resizeAttached = true;
      }
      applyPosition();
      render();
    }

    function unmount() {
      clearTimeout(toastTimer);
      isDragging = false;
      pendingRenderAfterDrag = false;
      if (resizeAttached) {
        window.removeEventListener('resize', onWindowResize);
        resizeAttached = false;
      }
      if (host.isConnected) host.remove();
    }

    return { mount, unmount, update, showToast, showBibtexModal };
  }

  NS.Toolbar = { createToolbar };
})();
