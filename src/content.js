/**
 * Content script main orchestrator (hardened against Astra Round 1 & Round 2):
 * - Immutable CrossRef request snapshots (`paperId + fingerprint + pageVersion + lifecycleGen`)
 *   with atomic rating replacement (explicit `null` clears stale fields) & raw vs enriched separation (P0-6).
 * - Continuous bounded AutoPager CrossRef enrichment queue (no 15-item permanent cutoff, P1-9).
 * - Full `MATCH_BATCH` chunk error recovery (marks failed chunks and continues instead of dropping tail, P1-9).
 * - Clean SPA route + disable -> re-enable reset (`activePageVersion = 0`, `lifecycleGen++`, clears `enrichedKeys`, P1-10).
 * - AJAX anchor replacement re-mount (`remountItems`, P2-7) & drawer full teardown + settings sync (P2-10).
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});
  if (NS._booted) return;
  NS._booted = true;

  const adapter = (NS.Adapters || []).find((a) => {
    try {
      return a.matches();
    } catch {
      return false;
    }
  });
  if (!adapter) return;

  const SKIP_ENRICH_WORK_TYPES = new Set(['book', 'book-chapter', 'patent', 'dissertation', 'newspaper']);

  let settings = { enabled: true };
  let filterState = { rank: 'all', hideRead: false };
  let translateOn = false;
  let translateLabel = '译';
  let enrichLabel = '';
  let activeAbort = new AbortController();
  let runner = null;
  let drawerRefreshTimer = null;
  let activePageVersion = 0;
  let lifecycleGen = 0;

  const recordMap = new Map();
  const translationMap = new Map();
  const enrichedKeys = new Set();
  const enrichQueue = [];
  let enrichRunning = false;
  let enrichDone = 0;
  let enrichTotal = 0;
  let orderedIds = [];

  function computeStats() {
    const st = { total: 0, A: 0, B: 0, C: 0, cas1: 0, sci: 0, cnT1: 0, cn: 0, warn: 0, review: 0, unknown: 0 };
    for (const id of orderedIds) {
      const rec = recordMap.get(id);
      if (!rec) continue;
      st.total++;
      const m = rec.match;
      const hasCcf = m && m.status !== 'unknown';
      const hasSci = Boolean(rec.sci && (rec.sci.casTier || rec.sci.jcrQuartile));
      const hasCn = Boolean(rec.cn && rec.cn.tier);
      if (m?.status === 'confirmed' && m.rank) {
        if (st[m.rank] !== undefined) st[m.rank]++;
      } else if (m?.status === 'probable' || m?.status === 'ambiguous') {
        st.review++;
      }
      if (hasSci) {
        st.sci++;
        if (rec.sci.casTier === 1) st.cas1++;
      }
      if (hasCn) {
        st.cn++;
        if (rec.cn.tier === 'T1') st.cnT1++;
      }
      if (rec.warning) st.warn++;
      if (!hasCcf && !hasSci && !hasCn) {
        st.unknown++;
      }
    }
    return st;
  }

  function getOrderedRecords() {
    return orderedIds.map((id) => recordMap.get(id)).filter(Boolean);
  }

  function syncUi() {
    const recs = getOrderedRecords();
    toolbar.update({
      stats: computeStats(),
      filter: filterState,
      translateOn,
      translateLabel,
      enrichLabel,
      site: adapter.site,
      settings,
    });
    drawer.updateData(recs, translationMap, adapter.site, translateOn, settings);
    applyDimming(recs);
  }

  function scheduleDrawerRefresh() {
    clearTimeout(drawerRefreshTimer);
    drawerRefreshTimer = setTimeout(() => {
      drawer.updateData(getOrderedRecords(), translationMap, adapter.site, translateOn, settings);
    }, 140);
  }

  function applyDimming(recs) {
    for (const rec of recs) {
      const targets = [rec.filterTarget, ...(rec.extraFilterEls || [])].filter(
        (el) => el && el.isConnected
      );
      if (targets.length === 0) continue;
      const hit = NS.Badges.matchesFilter(rec, filterState);
      for (const el of targets) {
        if (hit) el.classList.remove('cs-v2-dimmed');
        else el.classList.add('cs-v2-dimmed');
      }
    }
  }

  function clearAllInjectedDom() {
    for (const el of document.querySelectorAll('.cs-v2-row[data-cs-owned="1"], .cs-v2-zh[data-cs-owned="1"]')) {
      el.remove();
    }
    for (const el of document.querySelectorAll('.cs-v2-dimmed')) {
      el.classList.remove('cs-v2-dimmed');
    }
    for (const el of document.querySelectorAll('.cs-v2-flash')) {
      el.classList.remove('cs-v2-flash');
    }
  }

  async function copyToClipboard(text, buttonEl = null) {
    try {
      await navigator.clipboard.writeText(text);
      if (buttonEl) {
        const old = buttonEl.textContent;
        buttonEl.textContent = '已复制 ✓';
        setTimeout(() => {
          if (buttonEl.isConnected) buttonEl.textContent = old;
        }, 1400);
      } else {
        toolbar.showToast(`已复制规范链接：${text}`);
      }
    } catch {
      toolbar.showToast(`无法自动写入剪贴板，请手动复制：${text}`, 5000);
    }
  }

  function buildReadingItemPayload(rec) {
    return {
      title: rec.title || '',
      url: rec.url || '',
      doi: rec.doi || '',
      publishedDoi: rec.publishedDoi || '',
      arxivId: rec.arxivId || '',
      dblpKey: rec.dblpKey || '',
      ieeeDocId: rec.ieeeDocId || '',
    };
  }

  async function handleMarkVisited(paperId) {
    if (!settings?.enabled) return;
    const rec = typeof paperId === 'string' ? recordMap.get(paperId) : null;
    if (!rec) return;

    const prevReading = { ...(rec.reading || { visited: false, read: false }) };
    rec.reading = { ...prevReading, visited: true };
    renderCard(rec);
    syncUi();

    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'MARK_VISITED',
        item: buildReadingItemPayload(rec),
      });
      if (!resp?.ok) {
        rec.reading = prevReading;
        renderCard(rec);
        syncUi();
        if (resp?.error && !resp?.unidentifiable) {
          toolbar.showToast(`访问记录保存失败：${resp.error}`, 4000);
        }
        return;
      }
      if (resp.reading) {
        rec.reading = resp.reading;
        renderCard(rec);
        syncUi();
      }
    } catch (err) {
      rec.reading = prevReading;
      renderCard(rec);
      syncUi();
      toolbar.showToast(`访问记录未保存：${err?.message || '后台通信异常'}`, 4000);
    }
  }

  async function handleToggleRead(paperId) {
    if (!settings?.enabled) return;
    const rec = typeof paperId === 'string' ? recordMap.get(paperId) : null;
    if (!rec) return;

    const prevReading = { ...(rec.reading || { visited: false, read: false }) };
    const nextRead = !prevReading.read;
    rec.reading = { ...prevReading, read: nextRead };
    renderCard(rec);
    syncUi();

    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'TOGGLE_READ',
        read: nextRead,
        item: buildReadingItemPayload(rec),
      });
      if (!resp?.ok) {
        rec.reading = prevReading;
        renderCard(rec);
        syncUi();
        toolbar.showToast(`已读状态未保存：${resp?.error || '未知错误'}`, 4500);
        return;
      }
      if (resp.reading) {
        rec.reading = resp.reading;
        renderCard(rec);
        syncUi();
      }
    } catch (err) {
      rec.reading = prevReading;
      renderCard(rec);
      syncUi();
      toolbar.showToast(`已读状态未保存：${err?.message || '后台通信异常'}`, 4500);
    }
  }

  async function handleCopyBibtex(paperId, btnEl) {
    const rec = typeof paperId === 'string' ? recordMap.get(paperId) : null;
    if (!rec) return;

    const bareDoi = NS.Badges.extractBareDoi(rec.publishedDoi || rec.doi || '');
    if (!bareDoi && !rec.arxivId && rec.dblpKey) {
      window.open(`https://dblp.org/rec/${rec.dblpKey}.html?view=bibtex`, '_blank', 'noopener,noreferrer');
      return;
    }

    const oldLabel = btnEl ? btnEl.textContent : 'Bib';
    if (btnEl) btnEl.textContent = 'Bib…';
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'GET_BIBTEX',
        item: {
          title: rec.title || '',
          url: rec.url || '',
          doi: rec.doi || '',
          publishedDoi: rec.publishedDoi || '',
          arxivId: rec.arxivId || '',
          year: Number.isFinite(rec.year) ? rec.year : null,
        },
      });
      if (!resp?.ok || !resp.bibtex) {
        if (btnEl && btnEl.isConnected) btnEl.textContent = oldLabel;
        toolbar.showToast(resp?.error || '获取 BibTeX 失败，建议使用原站自带导出', 4200);
        return;
      }
      try {
        await navigator.clipboard.writeText(resp.bibtex);
        if (btnEl && btnEl.isConnected) {
          btnEl.textContent = 'Bib ✓';
          setTimeout(() => {
            if (btnEl.isConnected) btnEl.textContent = oldLabel;
          }, 1500);
        }
        toolbar.showToast('已复制标准 BibTeX ✓');
      } catch {
        if (btnEl && btnEl.isConnected) btnEl.textContent = oldLabel;
        toolbar.showBibtexModal(resp.bibtex, rec.title);
      }
    } catch (err) {
      if (btnEl && btnEl.isConnected) btnEl.textContent = oldLabel;
      toolbar.showToast(`BibTeX 请求失败：${err?.message || '异常'}`, 4000);
    }
  }

  function renderCard(rec) {
    if (!settings?.enabled) return;
    NS.Badges.mountOrUpdateRow(rec, {
      settings,
      onToggleRead: handleToggleRead,
      onCopyUrl: copyToClipboard,
      onCopyBibtex: handleCopyBibtex,
    });
    const zh = translationMap.get(rec.paperId) || '';
    NS.Badges.mountOrUpdateTranslation(rec, zh, translateOn);
  }

  async function runTranslation({ allowDownload = false } = {}) {
    if (!settings?.enabled) return;
    const recs = getOrderedRecords();
    if (recs.length === 0) return;

    const signal = activeAbort.signal;
    const res = await NS.EdgeTranslator.translateTitles(
      recs.map((r) => ({ paperId: r.paperId, title: r.title })),
      {
        allowDownload,
        signal,
        onProgress(pct) {
          translateLabel = pct !== null ? `下载 ${pct}%` : '下载中…';
          toolbar.update({ translateLabel, translateOn });
        },
        onItem(paperId, zhText) {
          if (signal.aborted || !settings?.enabled) return;
          translationMap.set(paperId, zhText);
          const rec = recordMap.get(paperId);
          if (rec) NS.Badges.mountOrUpdateTranslation(rec, zhText, translateOn);
          scheduleDrawerRefresh();
        },
      }
    );

    if (signal.aborted || !settings?.enabled) return;

    if (!res.ok) {
      translateOn = false;
      translateLabel = '译';
      toolbar.update({ translateOn, translateLabel });
      if (res.reason) toolbar.showToast(res.reason, 4800);
      return;
    }

    translateLabel = translateOn ? '译 ✓' : '译';
    toolbar.update({ translateOn, translateLabel });
    drawer.updateData(getOrderedRecords(), translationMap, adapter.site, translateOn, settings);
  }

  async function handleToggleTranslate() {
    if (!settings?.enabled) return;
    if (translateOn) {
      translateOn = false;
      translateLabel = '译';
      for (const rec of getOrderedRecords()) {
        NS.Badges.mountOrUpdateTranslation(rec, translationMap.get(rec.paperId) || '', false);
      }
      syncUi();
      return;
    }

    translateOn = true;
    translateLabel = '译…';
    toolbar.update({ translateOn, translateLabel });

    for (const rec of getOrderedRecords()) {
      const zh = translationMap.get(rec.paperId);
      if (zh) NS.Badges.mountOrUpdateTranslation(rec, zh, true);
    }

    await runTranslation({ allowDownload: true });
  }

  function handleLocateCard(paperId) {
    const rec = typeof paperId === 'string' ? recordMap.get(paperId) : null;
    const target = rec?.cardEl;
    if (!target || !target.isConnected) {
      toolbar.showToast('原卡片已被原网页翻页移除');
      return;
    }
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.add('cs-v2-flash');
    setTimeout(() => target.classList.remove('cs-v2-flash'), 1500);
  }

  const toolbar = NS.Toolbar.createToolbar({
    onFilterChange(next) {
      filterState = next;
      syncUi();
    },
    onOpenDrawer() {
      drawer.updateData(getOrderedRecords(), translationMap, adapter.site, translateOn, settings);
      drawer.open();
    },
    onToggleTranslate: handleToggleTranslate,
    onCopyCurrentUrl() {
      const firstDetail = adapter.isDetailPage?.() ? getOrderedRecords()[0] : null;
      const canonical = firstDetail ? NS.Badges.canonicalPaperUrl(firstDetail) : location.href;
      copyToClipboard(canonical || location.href);
    },
  });

  const drawer = NS.SortDrawer.createSortDrawer({
    onLocateCard: handleLocateCard,
    onToggleRead: handleToggleRead,
    onMarkVisited: handleMarkVisited,
  });

  /**
   * P0-6 & P1-9 FIX: Enqueue immutable snapshots for all eligible truncated Scholar cards
   * and drain continuously across AutoPager batches without losing items > 15!
   */
  function enqueueCrossrefEnrichment(candidates, pageVersion, gen, signal) {
    for (const rec of candidates) {
      const key = `${gen}|${pageVersion}|${rec.paperId}|${rec.fingerprint}`;
      if (enrichedKeys.has(key)) continue;
      enrichedKeys.add(key);

      // Immutable snapshot decoupled from mutable `rec` object (closing P0-6!)
      enrichQueue.push(
        Object.freeze({
          paperId: rec.paperId,
          fingerprint: rec.fingerprint,
          pageVersion,
          lifecycleGen: gen,
          signal,
          title: rec.title || '',
          firstAuthorSurname: rec.firstAuthorSurname || '',
          year: Number.isFinite(rec.year) ? rec.year : null,
          venue: rec.venue || '',
          doi: rec.rawDoi || '',
          workType: rec.workType || '',
        })
      );
      enrichTotal++;
    }
    if (!enrichRunning && enrichQueue.length > 0) {
      drainEnrichQueue();
    }
  }

  async function drainEnrichQueue() {
    if (enrichRunning) return;
    enrichRunning = true;
    try {
      while (enrichQueue.length > 0) {
        const snap = enrichQueue.shift();
        if (
          snap.signal.aborted ||
          !settings?.enabled ||
          snap.lifecycleGen !== lifecycleGen ||
          snap.pageVersion !== activePageVersion
        ) {
          continue;
        }

        // Skip if card already mutated or disappeared before sending
        const preLive = recordMap.get(snap.paperId);
        if (!preLive || preLive.fingerprint !== snap.fingerprint) {
          continue;
        }

        enrichDone++;
        enrichLabel = `补全 ${enrichDone}/${enrichTotal}`;
        toolbar.update({ enrichLabel });

        try {
          const resp = await chrome.runtime.sendMessage({
            type: 'ENRICH_ITEM',
            item: {
              paperId: snap.paperId,
              title: snap.title,
              firstAuthorSurname: snap.firstAuthorSurname,
              year: snap.year,
              venue: snap.venue,
              doi: snap.doi,
              workType: snap.workType,
            },
          });

          if (
            snap.signal.aborted ||
            !settings?.enabled ||
            snap.lifecycleGen !== lifecycleGen ||
            snap.pageVersion !== activePageVersion
          ) {
            break;
          }

          if (resp?.rateLimited) {
            enrichQueue.length = 0;
            enrichLabel = '';
            toolbar.update({ enrichLabel });
            break;
          }

          const en = resp?.enriched;
          if (en) {
            const live = recordMap.get(snap.paperId);
            if (live && live.fingerprint === snap.fingerprint) {
              // P0-6 FIX: Reject entire enrichment if raw page DOI conflicts with CrossRef DOI!
              const rawDoiNorm = NS.Badges.extractBareDoi(live.rawDoi || '').toLowerCase();
              const enDoiNorm = NS.Badges.extractBareDoi(en.doi || '').toLowerCase();
              if (rawDoiNorm && enDoiNorm && rawDoiNorm !== enDoiNorm) {
                continue;
              }

              // P0-6 FIX: Atomic replacement of ALL rating fields (explicit `null` clears stale SCI/CN/Warning!)
              live.enriched = en;
              if (en.containerTitle || en.rawType) {
                live.match = en.match;
                if (en.containerTitle) live.venueDisplay = en.containerTitle;
              } else if (en.match && en.match.status !== 'unknown') {
                live.match = en.match;
              }
              live.sci = en.sci || null;
              live.cn = en.cn || null;
              live.warning = en.warning || null;
              live.doi = live.rawDoi || en.doi || '';
              renderCard(live);
              syncUi();
            }
          }
        } catch {
          // non-fatal; continue next snapshot
        }
      }
    } finally {
      enrichRunning = false;
      enrichDone = 0;
      enrichTotal = 0;
      if (settings?.enabled) {
        enrichLabel = '';
        syncUi();
      }
    }
  }

  async function onScanResult({
    site,
    pageVersion,
    signal,
    allLiveItems,
    freshItems,
    remountItems = [],
    isDetailPage,
    markBatchOutcome,
  }) {
    const gen = lifecycleGen;
    if (!settings?.enabled || signal.aborted || pageVersion !== activePageVersion) return;

    orderedIds = allLiveItems.map((it) => it.paperId);
    const liveSet = new Set(orderedIds);
    for (const id of Array.from(recordMap.keys())) {
      if (!liveSet.has(id)) recordMap.delete(id);
    }

    // P0-6 FIX: Separate raw adapter fields (`rawDoi`, `rawVenueDisplay`) from enriched overlay (`enriched`)
    for (const it of allLiveItems) {
      const prev = recordMap.get(it.paperId);
      const rawDoi = it.doi || '';
      const rawVenueDisplay = it.venueDisplay || '';
      if (prev) {
        const fingerprintChanged = prev.fingerprint !== it.fingerprint;
        Object.assign(prev, it, { rawDoi, rawVenueDisplay });
        if (fingerprintChanged) {
          // Metadata changed -> wipe stale enrichment & ratings cleanly!
          prev.enriched = null;
          prev.match = null;
          prev.sci = null;
          prev.cn = null;
          prev.warning = null;
          prev.doi = rawDoi;
        } else if (prev.enriched) {
          // Unchanged card on normal DOM rescan -> preserve enriched DOI & venueDisplay!
          prev.doi = rawDoi || prev.enriched.doi || '';
          if (prev.enriched.containerTitle) {
            prev.venueDisplay = prev.enriched.containerTitle;
          }
        }
      } else {
        recordMap.set(it.paperId, {
          ...it,
          rawDoi,
          rawVenueDisplay,
          enriched: null,
          match: null,
          sci: null,
          cn: null,
          warning: null,
          codeUrls: [],
          reading: { visited: false, read: false },
        });
      }
    }

    if (allLiveItems.length > 0) {
      toolbar.mount();
    }

    // P2-7 FIX: Immediately re-mount badges for unchanged cards whose DOM anchor was replaced via AJAX
    for (const it of remountItems) {
      const rec = recordMap.get(it.paperId);
      if (rec) renderCard(rec);
    }

    if (freshItems.length > 0) {
      for (let i = 0; i < freshItems.length; i += 50) {
        if (signal.aborted || !settings?.enabled || gen !== lifecycleGen || pageVersion !== activePageVersion) {
          return;
        }
        const chunk = freshItems.slice(i, i + 50);
        const payload = chunk.map((it) => ({
          paperId: it.paperId,
          title: it.title,
          firstAuthorSurname: it.firstAuthorSurname || '',
          url: it.url,
          doi: it.doi || '',
          publishedDoi: it.publishedDoi || '',
          arxivId: it.arxivId || '',
          ieeeDocId: it.ieeeDocId || '',
          dblpKey: it.dblpKey || '',
          dblpTrackChecked: Boolean(it.dblpTrackChecked),
          booktitle: it.booktitle || '',
          venue: it.venue || '',
          journal: it.journal || '',
          pubType: it.pubType || '',
          workType: it.workType || '',
          expectedType: it.expectedType || '',
          langHint: it.langHint || '',
          truncated: Boolean(it.truncated),
          year: Number.isFinite(it.year) ? it.year : null,
          comments: it.comments || '',
          journalRef: it.journalRef || '',
          abstract: it.abstract || '',
        }));

        try {
          const resp = await chrome.runtime.sendMessage({
            type: 'MATCH_BATCH',
            site,
            items: payload,
          });
          if (signal.aborted || !settings?.enabled || gen !== lifecycleGen || pageVersion !== activePageVersion) {
            return;
          }
          if (!resp?.ok) {
            markBatchOutcome(chunk, false);
            continue;
          }

          markBatchOutcome(chunk, true);
          for (const res of resp.results || []) {
            const rec = recordMap.get(res.paperId);
            if (!rec) continue;
            const orig = chunk.find((c) => c.paperId === res.paperId);
            if (orig && rec.fingerprint !== orig.fingerprint) continue;
            rec.match = res.match;
            rec.sci = res.sci || null;
            rec.cn = res.cn || null;
            rec.warning = res.warning || null;
            rec.codeUrls = res.codeUrls || [];
            rec.reading = res.reading || { visited: false, read: false };
            renderCard(rec);
          }
          if (resp.readingCorrupted) {
            toolbar.showToast('警告：本地阅读记录存储异常，已暂停写入以防覆盖，请在设置页导出原始备份', 6000);
          }
        } catch (err) {
          // P1-9 FIX: Mark failed chunk AND continue remaining chunks (never abandon tail items in pending!)
          markBatchOutcome(chunk, false);
          console.debug('[ScholarTriage] MATCH_BATCH error:', err);
          continue;
        }
      }

      // Continuous CrossRef enrichment queue for ALL eligible truncated Google Scholar cards (P1-9 & P1-2)
      if (site === 'google-scholar' && settings?.enableCrossrefEnrich !== false) {
        const candidates = freshItems
          .map((it) => recordMap.get(it.paperId))
          .filter(
            (rec) =>
              rec &&
              rec.truncated &&
              !SKIP_ENRICH_WORK_TYPES.has(rec.workType || '') &&
              rec.title &&
              rec.title.length >= 12 &&
              (rec.match?.status !== 'confirmed' || !rec.sci)
          );
        if (candidates.length > 0) {
          enqueueCrossrefEnrichment(candidates, pageVersion, gen, signal);
        }
      }

      if (isDetailPage && freshItems.length === 1) {
        const pid = freshItems[0].paperId;
        const rec = recordMap.get(pid);
        if (rec && !rec.reading?.visited) {
          handleMarkVisited(pid);
        }
      }

      if (translateOn) {
        runTranslation({ allowDownload: false });
      } else if (settings.autoTranslateWhenReady) {
        const avail = await NS.EdgeTranslator.checkAvailability();
        if (!signal.aborted && settings?.enabled && gen === lifecycleGen && avail.status === 'available') {
          translateOn = true;
          translateLabel = '译 ✓';
          runTranslation({ allowDownload: false });
        }
      }
    }

    syncUi();
  }

  function onRouteReset(nextVersion) {
    lifecycleGen++;
    activePageVersion = nextVersion;
    activeAbort.abort();
    activeAbort = new AbortController();
    clearTimeout(drawerRefreshTimer);
    recordMap.clear();
    translationMap.clear();
    enrichedKeys.clear();
    enrichQueue.length = 0;
    enrichDone = 0;
    enrichTotal = 0;
    enrichLabel = '';
    orderedIds = [];
    filterState = { rank: 'all', hideRead: false };
    drawer.close();
    syncUi();
  }

  // P1-10 FIX: Reset `activePageVersion = 0` & increment `lifecycleGen` on symmetric enable/disable!
  function enableExtension() {
    if (runner) return;
    lifecycleGen++;
    activePageVersion = 0;
    activeAbort = new AbortController();
    recordMap.clear();
    translationMap.clear();
    enrichedKeys.clear();
    enrichQueue.length = 0;
    enrichDone = 0;
    enrichTotal = 0;
    enrichLabel = '';
    orderedIds = [];
    NS.EdgeTranslator.checkAvailability().catch(() => {});
    runner = NS.AdapterBase.createAdapterRunner(adapter, {
      onScanResult,
      onRouteReset,
      onMarkVisited: handleMarkVisited,
    });
    runner.start();
  }

  function disableExtension() {
    lifecycleGen++;
    activePageVersion = 0;
    activeAbort.abort();
    clearTimeout(drawerRefreshTimer);
    if (runner) {
      runner.destroy();
      runner = null;
    }
    translateOn = false;
    translateLabel = '译';
    enrichLabel = '';
    enrichQueue.length = 0;
    enrichDone = 0;
    enrichTotal = 0;
    enrichedKeys.clear();
    recordMap.clear();
    translationMap.clear();
    orderedIds = [];
    filterState = { rank: 'all', hideRead: false };
    drawer.destroy();
    toolbar.unmount();
    clearAllInjectedDom();
  }

  async function boot() {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.cs_settings_v1) return;
      const prevEnabled = Boolean(settings?.enabled);
      settings = changes.cs_settings_v1.newValue || settings;
      const nowEnabled = Boolean(settings?.enabled);

      if (!nowEnabled) {
        disableExtension();
      } else if (!prevEnabled && nowEnabled) {
        enableExtension();
      } else {
        for (const rec of getOrderedRecords()) renderCard(rec);
        syncUi();
      }
    });

    try {
      const resp = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
      settings = resp?.ok ? resp.settings : { enabled: true };
    } catch {
      settings = { enabled: true };
    }

    if (settings.enabled) {
      enableExtension();
    }
  }

  boot();
})();
