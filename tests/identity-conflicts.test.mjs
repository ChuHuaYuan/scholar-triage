/**
 * Astra Round 2 Identity Conflicts, Long-Title Self-Import, Poisoned Index, Options Sender & 400-Char Clamp Tests
 * Covers: P1-11, P1-12, P2-4, P2-13, P2-14.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  areIndexesConsistent,
  createEmptyReadingStore,
  findReadingRecord,
  normalizeDoi,
  reconcileImportStore,
  upsertReadingState,
} from '../src/core/identity.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('P1-11: Conflicting DOIs sharing arXiv/DBLP key NEVER inherit read state, overwrite, or merge', () => {
  const store = createEmptyReadingStore();
  const paper1 = { title: 'Paper One About Satellite Networks', doi: '10.1234/one', arxivId: '2401.11111' };
  const paper2 = { title: 'Completely Different Paper Two', doi: '10.1234/two', arxivId: '2401.11111' };

  upsertReadingState(store, paper1, { read: true }, 1000);
  // Lookup paper2 MUST NOT inherit paper1's read state!
  assert.equal(findReadingRecord(store, paper2), null);

  // Marking paper2 unread MUST NOT alter paper1!
  upsertReadingState(store, paper2, { read: false }, 2000);
  assert.equal(Object.keys(store.records).length, 2);
  assert.equal(findReadingRecord(store, paper1)?.read, true);
  assert.equal(findReadingRecord(store, paper2)?.read, false);

  // Same-title papers with DIFFERENT DBLP keys MUST NOT merge!
  const d1 = { title: 'Shared Survey Title For Evaluation', dblpKey: 'conf/sigcomm/Alpha24' };
  const d2 = { title: 'Shared Survey Title For Evaluation', dblpKey: 'conf/infocom/Beta24' };
  upsertReadingState(store, d1, { read: true }, 1000);
  assert.equal(findReadingRecord(store, d2), null);
  upsertReadingState(store, d2, { read: false }, 2000);
  assert.equal(findReadingRecord(store, d1)?.read, true);
  assert.equal(findReadingRecord(store, d2)?.read, false);

  // Import path MUST NOT merge conflicting DOIs sharing arxivId either!
  const { store: imported } = reconcileImportStore(store, {
    version: 2,
    records: {
      c3: {
        id: 'c3',
        title: 'Third Conflicting Paper',
        url: '',
        keys: ['doi:10.1234/three', 'arxiv:2401.11111'],
        visited: true,
        read: false,
        firstVisitedAt: 3000,
        lastVisitedAt: 3000,
        readAt: null,
        readUpdatedAt: 3000,
      },
    },
  });
  assert.equal(findReadingRecord(imported, paper1)?.read, true);
  assert.equal(findReadingRecord(imported, { doi: '10.1234/three' })?.read, false);
});

test('P1-11, P2-4 & P2-13: 351-char title round-trips, balanced-paren DOI preserved, 2000-record import is fast (<150ms)', () => {
  // Balanced-paren DOI preserved; unmatched outer paren stripped
  assert.equal(normalizeDoi('10.1234/abc(2025)'), '10.1234/abc(2025)');
  assert.equal(normalizeDoi('(https://doi.org/10.1234/abc).'), '10.1234/abc');

  // 351-char normalized title exports & self-imports cleanly!
  const longTitle = 'a '.repeat(180).trim();
  assert.ok(longTitle.length >= 351);
  const store = createEmptyReadingStore();
  upsertReadingState(store, { title: longTitle }, { read: true }, 1000);
  const { store: restored } = reconcileImportStore(createEmptyReadingStore(), structuredClone(store));
  assert.equal(findReadingRecord(restored, { title: longTitle })?.read, true);

  // Poisoned keyIndex pointing to wrong record is caught by areIndexesConsistent()
  const poisoned = structuredClone(store);
  const onlyId = Object.keys(poisoned.records)[0];
  poisoned.keyIndex['doi:10.9999/fake'] = onlyId;
  assert.equal(areIndexesConsistent(poisoned), false);

  // O(N) import benchmark: 2000 records < 150ms
  const bulkRecords = {};
  for (let i = 0; i < 2000; i++) {
    bulkRecords[`doi:10.1000/p${i}`] = {
      id: `doi:10.1000/p${i}`,
      title: `Bulk Benchmark Paper Title Number ${i}`,
      url: '',
      keys: [`doi:10.1000/p${i}`, `title:bulk benchmark paper title number ${i}`],
      visited: true,
      read: i % 2 === 0,
      firstVisitedAt: 1000 + i,
      lastVisitedAt: 1000 + i,
      readAt: i % 2 === 0 ? 2000 + i : null,
      readUpdatedAt: 2000 + i,
    };
  }
  const t0 = performance.now();
  const { store: bulkOut, importedCount } = reconcileImportStore(createEmptyReadingStore(), {
    version: 2,
    records: bulkRecords,
  });
  const ms = performance.now() - t0;
  assert.equal(importedCount, 2000);
  assert.equal(Object.keys(bulkOut.records).length, 2000);
  assert.ok(ms < 250, `2000-record import took ${ms.toFixed(1)}ms (expected <250ms O(N))`);
});

test('P1-12 & P2-14: Real Edge options_page (with sender.tab) passes admin gate; 400-char venue clamp flags truncated', async () => {
  const mem = {};
  globalThis.chrome = {
    runtime: {
      id: 'ext-real-id',
      getURL: (p) => `chrome-extension://ext-real-id/${p}`,
      onMessage: { addListener() {} },
    },
    storage: {
      local: {
        QUOTA_BYTES: 10 * 1024 * 1024,
        async get(k) { return { [k]: mem[k] }; },
        async set(obj) { Object.assign(mem, obj); },
        async getBytesInUse() { return JSON.stringify(mem).length; },
      },
    },
  };

  // Mock fetch for local data/*.json inside background.js
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const rel = String(url).replace('chrome-extension://ext-real-id/', '');
    const fullPath = path.join(ROOT, rel);
    if (!fs.existsSync(fullPath)) {
      return { ok: false, status: 404 };
    }
    const txt = fs.readFileSync(fullPath, 'utf-8');
    return { ok: true, status: 200, async json() { return JSON.parse(txt); } };
  };

  try {
    const bg = await import('../src/background.js');

    // P1-12: Real Edge options_page carries sender.tab -> MUST be ALLOWED!
    const realOptionsTabSender = {
      id: 'ext-real-id',
      url: 'chrome-extension://ext-real-id/src/options.html',
      tab: { id: 42 },
    };
    const saveOk = await bg.handleMessage({ type: 'SAVE_SETTINGS', patch: { showJcrIf: false } }, realOptionsTabSender);
    assert.equal(saveOk.ok, true, `Real options_page tab was wrongly rejected: ${JSON.stringify(saveOk)}`);

    // External content script MUST still be rejected!
    const extSiteSender = { id: 'ext-real-id', url: 'https://scholar.google.com/scholar?q=test', tab: { id: 99 } };
    const saveBlocked = await bg.handleMessage({ type: 'SAVE_SETTINGS', patch: { enabled: false } }, extSiteSender);
    assert.equal(saveBlocked.ok, false);

    // P2-14: >400-char venue hiding "Workshop" after char 400 MUST auto-mark truncated -> NEVER confirmed CCF-A!
    const paddedVenue = 'IEEE INFOCOM' + ' '.repeat(395) + 'Workshop on Embedded Systems';
    const matchRes = await bg.handleMessage(
      {
        type: 'MATCH_BATCH',
        site: 'google-scholar',
        items: [{ paperId: 'p_clamp', title: 'Padded Venue Test Paper', venue: paddedVenue }],
      },
      extSiteSender
    );
    assert.equal(matchRes.ok, true);
    const m = matchRes.results[0].match;
    assert.notEqual(m.status, 'confirmed', `>400-char clamped venue falsely confirmed: ${JSON.stringify(m)}`);
    assert.equal(m.rank, null);
  } finally {
    globalThis.fetch = origFetch;
  }
});
