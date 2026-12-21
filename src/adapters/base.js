/**
 * Hardened Adapter Runner Base (closing Astra Round 1 & Round 2 P0-6, P0-7, P1-3, P1-4, P1-9, P2-4, P2-7):
 * - Provides shared balanced-parenthesis `extractBareDoi()` & `extractBareArxivId()` for all adapters.
 * - Uses `WeakMap<Element, paperId>` for click links, updated on EVERY scan.
 * - Includes `firstAuthorSurname`, `pubType`, `workType`, `langHint`, `dblpTrackChecked` in metadata fingerprint.
 * - Detects AJAX anchor replacement / detached badge row (CNKI table re-render, P2-7) and signals `remountItems`.
 * - Automatically schedules bounded retry timers when `MATCH_BATCH` fails (`retries < 2`, P1-9).
 */
(() => {
  const NS = (globalThis.__SCHOLAR_TRIAGE__ = globalThis.__SCHOLAR_TRIAGE__ || {});

  function isOwnedNode(node) {
    if (!node) return false;
    if (node.nodeType === 1) {
      return (
        node.getAttribute('data-cs-owned') === '1' ||
        Boolean(node.closest && node.closest('[data-cs-owned="1"]'))
      );
    }
    if (node.parentElement) {
      return Boolean(node.parentElement.closest('[data-cs-owned="1"]'));
    }
    return false;
  }

  function isSelfOnlyMutation(records) {
    for (const m of records) {
      if (isOwnedNode(m.target)) continue;
      if (m.type === 'childList') {
        const nodes = [...m.addedNodes, ...m.removedNodes];
        if (nodes.length === 0) continue;
        if (nodes.some((n) => !isOwnedNode(n))) return false;
      } else {
        return false;
      }
    }
    return true;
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
      if (last === ')') {
        const opens = (doi.match(/\(/g) || []).length;
        const closes = (doi.match(/\)/g) || []).length;
        if (closes > opens) {
          doi = doi.slice(0, -1);
          continue;
        }
      }
      if (last === ']') {
        const opens = (doi.match(/\[/g) || []).length;
        const closes = (doi.match(/\]/g) || []).length;
        if (closes > opens) {
          doi = doi.slice(0, -1);
          continue;
        }
      }
      break;
    }
    return doi;
  }

  function extractBareArxivId(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const s = raw.trim();
    const mNew = s.match(/(?:arxiv:|\/abs\/|\/pdf\/|^)(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?/i);
    if (mNew) return mNew[1];
    const mOld = s.match(/(?:arxiv:|\/abs\/|\/pdf\/|^)([a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v\d+)?(?:\.pdf)?/i);
    if (mOld) return mOld[1].toLowerCase();
    return '';
  }

  function simpleHash(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function makePaperId(site, item) {
    const basis =
      item.doi ||
      item.publishedDoi ||
      item.arxivId ||
      item.ieeeDocId ||
      item.dblpKey ||
      `${item.title || ''}|${item.venue || ''}`;
    return `${site}_${simpleHash(basis)}`;
  }

  function makeMetadataFingerprint(item) {
    return simpleHash(
      [
        item.title || '',
        item.firstAuthorSurname || '',
        item.venue || '',
        item.booktitle || '',
        item.journal || '',
        item.dblpKey || '',
        item.dblpTrackChecked ? '1' : '0',
        item.doi || '',
        item.publishedDoi || '',
        item.arxivId || '',
        item.ieeeDocId || '',
        item.pubType || '',
        item.workType || '',
        item.expectedType || '',
        item.langHint || '',
        item.truncated ? '1' : '0',
        item.comments || '',
        item.journalRef || '',
        item.year ?? '',
        item.citations ?? '',
      ].join('\u001f')
    );
  }

  function hasMountedBadgeRow(anchor, paperId) {
    const parent = anchor?.parentElement;
    if (!parent || typeof parent.querySelector !== 'function') return true;
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(paperId) : paperId.replace(/"/g, '\\"');
    return Boolean(parent.querySelector(`.cs-v2-row[data-cs-paper-id="${escaped}"]`));
  }

  function createAdapterRunner(adapter, callbacks) {
    let pageVersion = 0;
    let scanSeq = 0;
    let abortCtrl = new AbortController();
    let observer = null;
    let observedRoot = null;
    let scanTimer = null;
    let retryTimer = null;
    let routePollTimer = null;
    let lastHref = location.href;
    let destroyed = false;

    // Element -> { paperId, pageVersion, fingerprint, badgeAnchor, status: 'pending'|'done'|'failed', retries }
    const elementState = new WeakMap();
    const linkToPaperId = new WeakMap();
    const clickBound = new WeakSet();

    function disconnectObserver() {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      observedRoot = null;
    }

    function attachObserver() {
      const container = adapter.getObserveRoot();
      if (!container) return;
      if (observedRoot === container && observer) return;
      disconnectObserver();
      observedRoot = container;
      observer = new MutationObserver((mutations) => {
        if (destroyed || isSelfOnlyMutation(mutations)) return;
        scheduleScan(140);
      });
      observer.observe(container, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['href'],
      });
    }

    function scheduleScan(delayMs = 80) {
      if (destroyed) return;
      clearTimeout(scanTimer);
      scanTimer = setTimeout(() => {
        runScan();
      }, delayMs);
    }

    function scheduleFailedRetry(delayMs = 1200) {
      if (destroyed || retryTimer) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!destroyed) runScan();
      }, delayMs);
    }

    async function runScan() {
      if (destroyed) return;
      attachObserver();

      const currentVersion = pageVersion;
      const currentSeq = ++scanSeq;
      const signal = abortCtrl.signal;

      let extracted = [];
      try {
        extracted = adapter.extractItems() || [];
      } catch (err) {
        console.debug('[ScholarTriage] extract no-op:', err);
        return;
      }

      if (signal.aborted || currentVersion !== pageVersion || destroyed) return;

      const freshItems = [];
      const remountItems = [];
      const allLiveItems = [];
      const seenIds = new Set();

      extracted.forEach((raw, idx) => {
        if (!raw || !raw.cardEl || !raw.badgeAnchor) return;
        let pid = raw.paperId || makePaperId(adapter.site, raw);
        if (seenIds.has(pid)) pid = `${pid}_${idx}`;
        seenIds.add(pid);

        const fingerprint = makeMetadataFingerprint(raw);
        const item = { ...raw, paperId: pid, orderIndex: idx, fingerprint };
        allLiveItems.push(item);

        if (item.titleLinkEl) {
          linkToPaperId.set(item.titleLinkEl, pid);
          if (!clickBound.has(item.titleLinkEl)) {
            clickBound.add(item.titleLinkEl);
            const linkRef = item.titleLinkEl;
            linkRef.addEventListener('click', () => {
              if (destroyed) return;
              const livePid = linkToPaperId.get(linkRef);
              if (livePid) callbacks.onMarkVisited(livePid);
            });
          }
        }

        const prev = elementState.get(item.cardEl);
        const sameIdentity =
          prev &&
          prev.paperId === pid &&
          prev.pageVersion === currentVersion &&
          prev.fingerprint === fingerprint;

        if (!sameIdentity) {
          elementState.set(item.cardEl, {
            paperId: pid,
            pageVersion: currentVersion,
            fingerprint,
            badgeAnchor: item.badgeAnchor,
            status: 'pending',
            retries: 0,
          });
          freshItems.push(item);
        } else if (prev.status === 'failed' && prev.retries < 2) {
          prev.status = 'pending';
          prev.retries += 1;
          prev.badgeAnchor = item.badgeAnchor;
          freshItems.push(item);
        } else if (
          prev.status === 'done' &&
          (prev.badgeAnchor !== item.badgeAnchor || !hasMountedBadgeRow(item.badgeAnchor, pid))
        ) {
          // P2-7 FIX: Same card/metadata after AJAX partial DOM replacement -> re-mount badge row immediately!
          prev.badgeAnchor = item.badgeAnchor;
          remountItems.push(item);
        }
      });

      function markBatchOutcome(processedItems, ok) {
        if (destroyed || currentVersion !== pageVersion) return;
        let needsRetry = false;
        let maxRetry = 0;
        for (const it of processedItems) {
          const st = elementState.get(it.cardEl);
          if (!st || st.paperId !== it.paperId || st.fingerprint !== it.fingerprint) continue;
          st.status = ok ? 'done' : 'failed';
          if (!ok && st.retries < 2) {
            needsRetry = true;
            maxRetry = Math.max(maxRetry, st.retries);
          }
        }
        if (needsRetry) {
          scheduleFailedRetry(1200 * (maxRetry + 1));
        }
      }

      await callbacks.onScanResult({
        site: adapter.site,
        pageVersion: currentVersion,
        scanSeq: currentSeq,
        signal,
        allLiveItems,
        freshItems,
        remountItems,
        isDetailPage: Boolean(adapter.isDetailPage && adapter.isDetailPage()),
        markBatchOutcome,
      });
    }

    function handleRouteChange() {
      if (destroyed) return;
      pageVersion++;
      clearTimeout(retryTimer);
      retryTimer = null;
      abortCtrl.abort();
      abortCtrl = new AbortController();
      disconnectObserver();
      callbacks.onRouteReset(pageVersion);
      scheduleScan(180);
    }

    function onPopOrHash() {
      if (location.href !== lastHref) {
        lastHref = location.href;
        handleRouteChange();
      }
    }

    function start() {
      lastHref = location.href;
      window.addEventListener('popstate', onPopOrHash);
      window.addEventListener('hashchange', onPopOrHash);
      routePollTimer = setInterval(() => {
        if (destroyed) return;
        if (location.href !== lastHref) {
          lastHref = location.href;
          handleRouteChange();
        } else if (!observedRoot || !observedRoot.isConnected) {
          attachObserver();
          if (observedRoot) scheduleScan(120);
        }
      }, 600);

      scheduleScan(40);
    }

    function destroy() {
      destroyed = true;
      clearTimeout(scanTimer);
      clearTimeout(retryTimer);
      retryTimer = null;
      clearInterval(routePollTimer);
      abortCtrl.abort();
      disconnectObserver();
      window.removeEventListener('popstate', onPopOrHash);
      window.removeEventListener('hashchange', onPopOrHash);
    }

    return { start, destroy, rescan: () => scheduleScan(20) };
  }

  NS.AdapterBase = {
    createAdapterRunner,
    makePaperId,
    makeMetadataFingerprint,
    simpleHash,
    extractBareDoi,
    extractBareArxivId,
  };
})();
