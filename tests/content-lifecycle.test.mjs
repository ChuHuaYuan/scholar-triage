/**
 * Astra Round 2 Content Script Lifecycle, Async Out-of-Order CrossRef, AutoPager 90-Item,
 * Toolbar Resize Re-Attach & SortDrawer Teardown Tests
 * Covers: P0-6, P1-9, P1-10, P2-7, P2-8, P2-9, P2-10.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createMiniDom() {
  const windowListeners = new Map();
  const docListeners = new Map();

  function addL(map, ev, fn) {
    if (!map.has(ev)) map.set(ev, new Set());
    map.get(ev).add(fn);
  }
  function remL(map, ev, fn) {
    map.get(ev)?.delete(fn);
  }

  function makeEl(tag = 'div', connected = false) {
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      id: '',
      textContent: '',
      value: '',
      hidden: false,
      style: {},
      children: [],
      attrs: new Map(),
      listeners: new Map(),
      parentElement: null,
      isConnected: connected,
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (this._set.has(c)) this._set.delete(c);
            else this._set.add(c);
          } else if (force) this._set.add(c);
          else this._set.delete(c);
        },
        contains(c) { return this._set.has(c); },
      },
      setAttribute(k, v) { this.attrs.set(k, String(v)); },
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      appendChild(child) {
        child.parentElement = this;
        const propagate = (node, val) => {
          node.isConnected = val;
          for (const ch of node.children || []) propagate(ch, val);
        };
        propagate(child, this.isConnected);
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        child.parentElement = null;
        const propagate = (node) => {
          node.isConnected = false;
          for (const ch of node.children || []) propagate(ch);
        };
        propagate(child);
      },
      remove() {
        if (this.parentElement) this.parentElement.removeChild(this);
        this.isConnected = false;
      },
      get firstChild() { return this.children[0] || null; },
      addEventListener(ev, fn) { addL(this.listeners, ev, fn); },
      removeEventListener(ev, fn) { remL(this.listeners, ev, fn); },
      dispatchEvent(ev) {
        for (const fn of this.listeners.get(ev.type) || []) fn(ev);
      },
      getBoundingClientRect() { return { left: 16, top: 700, right: 200, bottom: 738, width: 184, height: 38 }; },
      attachShadow() {
        const sh = makeEl('shadow-root', this.isConnected);
        this.shadowRoot = sh;
        return sh;
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      setPointerCapture() {},
      releasePointerCapture() {},
      focus() {},
      select() {},
    };
    return el;
  }

  const documentElement = makeEl('html', true);
  const body = makeEl('body', true);
  const document = {
    documentElement,
    body,
    createElement: (tag) => makeEl(tag, false),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    querySelectorAll: () => [],
    addEventListener: (ev, fn) => addL(docListeners, ev, fn),
    removeEventListener: (ev, fn) => remL(docListeners, ev, fn),
  };

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (ev, fn) => addL(windowListeners, ev, fn),
    removeEventListener: (ev, fn) => remL(windowListeners, ev, fn),
    dispatchEvent(ev) {
      for (const fn of windowListeners.get(ev.type) || []) fn(ev);
    },
  };

  return { document, windowObj, windowListeners, docListeners, makeEl };
}

test('P2-8 & P2-9: Toolbar re-attaches resize listener after unmount->mount and preserves drag handle mid-drag', () => {
  const { document, windowObj, windowListeners } = createMiniDom();
  const ctx = {
    globalThis: {},
    document,
    window: windowObj,
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/ui/toolbar.js'), 'utf-8'), ctx);

  const tb = ctx.__SCHOLAR_TRIAGE__.Toolbar.createToolbar({
    onFilterChange() {},
    onOpenDrawer() {},
    onToggleTranslate() {},
    onCopyCurrentUrl() {},
  });

  // Before mount: 0 resize listeners
  assert.equal(windowListeners.get('resize')?.size || 0, 0);
  tb.mount();
  assert.equal(windowListeners.get('resize')?.size, 1);
  tb.unmount();
  assert.equal(windowListeners.get('resize')?.size, 0);
  // P2-8 FIX: Re-mount MUST re-attach resize listener!
  tb.mount();
  assert.equal(windowListeners.get('resize')?.size, 1);

  // P2-9 FIX: Mid-drag update MUST NOT tear down bar / lose pointer capture!
  const host = document.documentElement.children[0];
  const bar = host.shadowRoot.children[1];
  const brand = bar.children[0];
  brand.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 20, clientY: 710, pointerId: 1, preventDefault() {} });
  tb.update({ enrichLabel: '补全 1/5' });
  // Still the exact same brand element instance attached to bar!
  assert.equal(bar.children[0], brand);
  brand.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  tb.unmount();
});

test('P2-10: SortDrawer detaches keydown & removes host on destroy()', () => {
  const { document, windowObj, docListeners } = createMiniDom();
  const ctx = {
    globalThis: { __SCHOLAR_TRIAGE__: { Badges: { matchesFilter: () => true, buildRankTooltip: () => '', buildSciTooltip: () => '' } } },
    document,
    window: windowObj,
    requestAnimationFrame: (fn) => fn(),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/ui/sort-drawer.js'), 'utf-8'), ctx);

  const drawer = ctx.__SCHOLAR_TRIAGE__.SortDrawer.createSortDrawer({
    onLocateCard() {},
    onToggleRead() {},
    onMarkVisited() {},
  });

  assert.equal(docListeners.get('keydown')?.size || 0, 0);
  drawer.open();
  assert.equal(docListeners.get('keydown')?.size, 1);
  assert.equal(document.documentElement.children.length, 1);
  drawer.destroy();
  assert.equal(docListeners.get('keydown')?.size, 0);
  assert.equal(document.documentElement.children.length, 0);
});

test('P0-6 & P1-10: Async out-of-order CrossRef never mixes cards; SPA route + disable -> re-enable recovers cleanly', async () => {
  const { document, windowObj, makeEl } = createMiniDom();
  let storageChangeCb = null;
  let currentHref = 'https://scholar.google.com/scholar?q=satellite';
  let extractedItems = [];
  let matchCalls = 0;
  let renderedRecords = new Map();
  let enrichDeferred = [];

  const ctx = {
    globalThis: {},
    document,
    window: windowObj,
    location: {
      get href() { return currentHref; },
      hostname: 'scholar.google.com',
      pathname: '/scholar',
    },
    AbortController,
    MutationObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => fn(),
    chrome: {
      storage: {
        onChanged: {
          addListener(fn) { storageChangeCb = fn; },
        },
      },
      runtime: {
        async sendMessage(msg) {
          if (msg.type === 'GET_SETTINGS') {
            return { ok: true, settings: { enabled: true, enableCrossrefEnrich: true } };
          }
          if (msg.type === 'MATCH_BATCH') {
            matchCalls++;
            return {
              ok: true,
              results: msg.items.map((it) => ({
                paperId: it.paperId,
                match: { status: 'probable', rank: null, candidateRank: 'A', displayLabel: '疑似 CCF-A (截断)' },
                sci: null,
                cn: null,
                warning: null,
                codeUrls: [],
                reading: { visited: false, read: false },
              })),
            };
          }
          if (msg.type === 'ENRICH_ITEM') {
            return await new Promise((resolve) => {
              enrichDeferred.push({ item: msg.item, resolve });
            });
          }
          return { ok: true };
        },
      },
    },
  };
  ctx.globalThis = ctx;

  // Load real AdapterBase
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/adapters/base.js'), 'utf-8'), ctx);
  // Register stub UI + Translator + test Scholar adapter
  const NS = ctx.__SCHOLAR_TRIAGE__;
  NS.Badges = {
    mountOrUpdateRow(rec) { renderedRecords.set(rec.paperId, structuredClone({ match: rec.match, sci: rec.sci, warning: rec.warning, doi: rec.doi, year: rec.year })); },
    mountOrUpdateTranslation() {},
    matchesFilter: () => true,
    extractBareDoi: (raw) => NS.AdapterBase.extractBareDoi(raw),
    canonicalPaperUrl: (r) => r.url || '',
  };
  NS.Toolbar = { createToolbar: () => ({ mount() {}, unmount() {}, update() {}, showToast() {}, showBibtexModal() {} }) };
  NS.SortDrawer = { createSortDrawer: () => ({ open() {}, close() {}, destroy() {}, updateData() {} }) };
  NS.EdgeTranslator = { checkAvailability: async () => ({ status: 'unavailable' }) };
  NS.Adapters = [
    {
      site: 'google-scholar',
      matches: () => true,
      getObserveRoot: () => document.body,
      extractItems: () => extractedItems,
    },
  ];

  const card1 = makeEl('div');
  const anchor1 = makeEl('h3');
  card1.appendChild(anchor1);
  extractedItems = [
    {
      paperId: 'gs_card1',
      cardEl: card1,
      filterTarget: card1,
      badgeAnchor: anchor1,
      title: 'Out Of Order Enrichment Verification Paper Title',
      venue: 'Wireless Personal ...',
      truncated: true,
      year: 2025,
    },
  ];

  // Boot content.js
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf-8'), ctx);
  await new Promise((r) => setTimeout(r, 90));

  assert.equal(matchCalls, 1);
  assert.equal(enrichDeferred.length, 1, 'First CrossRef enrichment should be in-flight for 2025 card');

  // Card mutates in-place to a DIFFERENT 2021 INFOCOM paper while 2025 CrossRef request is still in-flight!
  extractedItems = [
    {
      paperId: 'gs_card1',
      cardEl: card1,
      filterTarget: card1,
      badgeAnchor: anchor1,
      title: 'Out Of Order Enrichment Verification Paper Title',
      venue: 'IEEE INFOCOM ...',
      truncated: true,
      year: 2021,
    },
  ];

  // Trigger REAL SPA route change (popstate) so activePageVersion increments to 1!
  currentHref = 'https://scholar.google.com/scholar?q=satellite&start=10';
  windowObj.dispatchEvent({ type: 'popstate' });
  await new Promise((r) => setTimeout(r, 230));
  assert.ok(matchCalls >= 2, 'SPA route change should trigger new scan at pageVersion=1');

  const staleReq = enrichDeferred.shift();

  // Disable extension while activePageVersion === 1, then resolve stale 2025 response
  storageChangeCb({ cs_settings_v1: { newValue: { enabled: false, enableCrossrefEnrich: true } } }, 'local');
  if (staleReq) {
    staleReq.resolve({
      ok: true,
      enriched: {
        paperId: 'gs_card1',
        doi: '10.1234/2025-wpc',
        containerTitle: 'Wireless Personal Communications',
        rawType: 'journal-article',
        match: { status: 'unknown', rank: null },
        sci: { casTier: 4, jcrQuartile: 'Q3' },
        cn: null,
        warning: { year: 2025, displayLabel: '⚠️ 预警(2025)' },
      },
    });
  }
  await new Promise((r) => setTimeout(r, 30));

  // P1-10: Re-enable extension -> activePageVersion resets to 0 to match fresh runner!
  renderedRecords.clear();
  enrichDeferred.length = 0;
  const beforeMatches = matchCalls;
  storageChangeCb({ cs_settings_v1: { newValue: { enabled: true, enableCrossrefEnrich: true } } }, 'local');
  await new Promise((r) => setTimeout(r, 90));

  assert.equal(matchCalls, beforeMatches + 1, 'Re-enabling after SPA route change MUST execute MATCH_BATCH');
  assert.equal(enrichDeferred.length, 1, 'Re-enabling extension MUST clear enrichedKeys and enqueue 2021 card');

  // Resolve 2021 INFOCOM request with null sci & null warning
  enrichDeferred.shift().resolve({
    ok: true,
    enriched: {
      paperId: 'gs_card1',
      doi: '10.1109/INFOCOM.2021.1',
      containerTitle: 'IEEE INFOCOM 2021',
      rawType: 'proceedings-article',
      match: { status: 'confirmed', rank: 'A', displayLabel: 'CCF-A' },
      sci: null,
      cn: null,
      warning: null,
    },
  });
  await new Promise((r) => setTimeout(r, 30));

  const finalRec = renderedRecords.get('gs_card1');
  assert.ok(finalRec);
  assert.equal(finalRec.year, 2021);
  assert.equal(finalRec.doi, '10.1109/INFOCOM.2021.1');
  assert.equal(finalRec.match.rank, 'A');
  assert.equal(finalRec.sci, null, 'Stale 2025 SCI MUST NOT leak onto 2021 INFOCOM card');
  assert.equal(finalRec.warning, null, 'Stale 2025 Warning MUST NOT leak onto 2021 INFOCOM card');
});

test('P1-9: 90-item AutoPager enriches beyond 15 items and survives partial MATCH_BATCH chunk failure', async () => {
  const { document, windowObj, makeEl } = createMiniDom();
  let batchNum = 0;
  let enrichedIds = [];
  const extractedItems = Array.from({ length: 90 }, (_, i) => {
    const card = makeEl('div', true);
    const anchor = makeEl('h3', true);
    card.appendChild(anchor);
    return {
      paperId: `ap_${i}`,
      cardEl: card,
      filterTarget: card,
      badgeAnchor: anchor,
      title: `AutoPager Truncated Satellite Paper Number ${i} Title`,
      venue: 'Remote Sensing of ...',
      truncated: true,
      year: 2024,
    };
  });

  const ctx = {
    globalThis: {},
    document,
    window: windowObj,
    location: { href: 'https://scholar.google.com/scholar?q=ap', hostname: 'scholar.google.com', pathname: '/scholar' },
    AbortController,
    MutationObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => fn(),
    chrome: {
      storage: { onChanged: { addListener() {} } },
      runtime: {
        async sendMessage(msg) {
          if (msg.type === 'GET_SETTINGS') return { ok: true, settings: { enabled: true, enableCrossrefEnrich: true } };
          if (msg.type === 'MATCH_BATCH') {
            batchNum++;
            // Simulate first chunk (50 items) throwing, second chunk (40 items) succeeding immediately!
            if (batchNum === 1) throw new Error('Simulated SW wakeup glitch');
            return {
              ok: true,
              results: msg.items.map((it) => ({
                paperId: it.paperId,
                match: { status: 'unknown', rank: null },
                sci: null,
                cn: null,
                warning: null,
                codeUrls: [],
                reading: { visited: false, read: false },
              })),
            };
          }
          if (msg.type === 'ENRICH_ITEM') {
            enrichedIds.push(msg.item.paperId);
            return { ok: true, enriched: null };
          }
          return { ok: true };
        },
      },
    },
  };
  ctx.globalThis = ctx;

  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/adapters/base.js'), 'utf-8'), ctx);
  const NS = ctx.__SCHOLAR_TRIAGE__;
  NS.Badges = {
    mountOrUpdateRow() {},
    mountOrUpdateTranslation() {},
    matchesFilter: () => true,
    extractBareDoi: (raw) => NS.AdapterBase.extractBareDoi(raw),
    canonicalPaperUrl: (r) => r.url || '',
  };
  NS.Toolbar = { createToolbar: () => ({ mount() {}, unmount() {}, update() {}, showToast() {}, showBibtexModal() {} }) };
  NS.SortDrawer = { createSortDrawer: () => ({ open() {}, close() {}, destroy() {}, updateData() {} }) };
  NS.EdgeTranslator = { checkAvailability: async () => ({ status: 'unavailable' }) };
  NS.Adapters = [
    { site: 'google-scholar', matches: () => true, getObserveRoot: () => document.body, extractItems: () => extractedItems },
  ];

  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf-8'), ctx);
  await new Promise((r) => setTimeout(r, 220));

  // Second chunk (40 items) MUST NOT be abandoned when first chunk throws, AND >15 items MUST enrich!
  assert.ok(batchNum >= 2, `Expected second chunk to run despite chunk 1 error, got batchNum=${batchNum}`);
  assert.ok(enrichedIds.length > 20, `Expected >20 items enriched (no 15-item permanent cutoff), got ${enrichedIds.length}`);
});
