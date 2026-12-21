/**
 * Comprehensive regression test suite directly verifying every P0 / P1 / P2 finding
 * from Astra's independent code audit.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { resolveArxivOffline } from '../src/core/arxiv-parser.js';
import {
  createEmptyReadingStore,
  findReadingRecord,
  reconcileImportStore,
  upsertReadingState,
} from '../src/core/identity.js';
import { CCFMatcher } from '../src/core/matcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const dataset = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ccf-2026.json'), 'utf-8'));
const matcher = new CCFMatcher(dataset);

test('P0-1: All 5 real DBLP counterexamples + Technical Brief / Summary / bogus booktitle sweep', () => {
  // 1. Real DBLP non-main tracks
  const nonMainCases = [
    { dblpKey: 'conf/sigcomm/ZhongLLDZC24', booktitle: 'SIGCOMM (Posters and Demos) 2024', expectedType: 'conference' },
    { dblpKey: 'conf/infocom/TanLLWWL25', booktitle: 'INFOCOM WKSHPS 2025', expectedType: 'conference' },
    { dblpKey: 'conf/www/Tang0SGR24', booktitle: 'WWW (Companion Volume) 2024', expectedType: 'conference' },
    { dblpKey: 'conf/acl/Xiao024', booktitle: 'ACL (Findings) 2024', expectedType: 'conference' },
    { dblpKey: 'conf/www/Test24', booktitle: 'WWW 2024 (Technical Brief)', expectedType: 'conference' },
    { dblpKey: 'conf/infocom/Test25', booktitle: 'INFOCOM Summary', expectedType: 'conference' },
    { dblpKey: 'conf/infocom/Test25', booktitle: 'IEEE Access', expectedType: 'conference' },
    { dblpKey: 'conf/infocom/Test25', booktitle: 'Sample Author', expectedType: 'conference' },
  ];
  for (const c of nonMainCases) {
    const res = matcher.matchVenue(c);
    assert.notEqual(res.status, 'confirmed', `Must NOT confirm: ${JSON.stringify(c)} -> ${JSON.stringify(res)}`);
    assert.equal(res.rank, null);
  }

  // 2. Real DBLP HotSec sharing conf/uss with USENIX Security (A) -> must match HotSec (C), NEVER A!
  const hotsec = matcher.matchVenue({
    dblpKey: 'conf/uss/CardenasAS08',
    booktitle: 'HotSec 2008',
    expectedType: 'conference',
  });
  assert.equal(hotsec.status, 'confirmed');
  assert.equal(hotsec.rank, 'C', `HotSec must be C, got ${JSON.stringify(hotsec)}`);

  // 3. Sweep ALL conferences with DBLP keys replacing booktitle with "Sample Author" -> 0 confirmed!
  let bogusConfirmed = 0;
  for (const v of dataset.venues) {
    if (v.type !== 'conference' || !v.dblpKeys?.length) continue;
    const res = matcher.matchVenue({
      dblpKey: `${v.dblpKeys[0]}/Bogus25`,
      booktitle: 'Sample Author',
      expectedType: 'conference',
    });
    if (res.status === 'confirmed') bogusConfirmed++;
  }
  assert.equal(bogusConfirmed, 0, `Bogus booktitle sweep had ${bogusConfirmed} false confirmations`);
});

test('P0-2 & P1-8: Non-CCF substring false-positive sweep (8 cases) + inverted expectedType sweep (0 confirmed)', () => {
  const nonCcfCases = [
    'IEEE Transactions on Artificial Intelligence',
    'Artificial Intelligence Review',
    'IEEE Conference on Artificial Intelligence (CAI)',
    'Journal of Artificial Intelligence and Soft Computing Research',
    'International Conference on Machine Learning and Applications',
    'International Journal of Machine Learning and Cybernetics',
    'International Journal of Computer Networks and Communications',
    'ACM SIGCOMM Computer Communication Review',
  ];
  for (const venue of nonCcfCases) {
    const res = matcher.matchVenue({ venue });
    assert.notEqual(res.status, 'confirmed', `Substring false positive on "${venue}": ${JSON.stringify(res)}`);
    assert.equal(res.rank, null);
  }

  // Explicit type conflicts must NEVER confirm
  assert.notEqual(matcher.matchVenue({ venue: 'CVM', expectedType: 'journal' }).status, 'confirmed');
  assert.notEqual(matcher.matchVenue({ venue: 'SIGCOMM', expectedType: 'journal' }).status, 'confirmed');
  assert.notEqual(
    matcher.matchVenue({ venue: 'IEEE Transactions on Mobile Computing', expectedType: 'conference' }).status,
    'confirmed'
  );

  // Sweep ALL venues with inverted expectedType -> 0 confirmed for wrong type
  let invertedConfirmed = 0;
  for (const v of dataset.venues) {
    const wrongType = v.type === 'journal' ? 'conference' : 'journal';
    const res = matcher.matchVenue({ venue: v.fullName, expectedType: wrongType });
    if (res.status === 'confirmed' && res.venue?.id === v.id) {
      invertedConfirmed++;
    }
  }
  assert.equal(invertedConfirmed, 0, `Inverted expectedType falsely confirmed ${invertedConfirmed} venues`);

  // P1-8: journals/pc must resolve to Parallel Computing journal (NOT conf/parco!)
  const pcJournal = matcher.matchVenue({
    dblpKey: 'journals/pc/Paper24',
    journal: 'Parallel Computing',
    expectedType: 'journal',
  });
  assert.equal(pcJournal.status, 'confirmed');
  assert.equal(pcJournal.venue.type, 'journal');
  assert.equal(pcJournal.venue.id, 'journals/pc');
});

test('P1-1: Independent Workshop boundaries (exempt own title, reject satellite & sub-workshops)', () => {
  // Own titles -> confirmed
  assert.equal(
    matcher.matchVenue({ venue: 'Proceedings of the 23rd ACM Workshop on Hot Topics in Networks' }).rank,
    'C'
  );
  assert.equal(
    matcher.matchVenue({ venue: 'IEEE/ACM International Symposium on Quality of Service' }).rank,
    'B'
  );
  assert.equal(matcher.matchVenue({ dblpKey: 'conf/apnet/P25', booktitle: 'APNet 2025' }).rank, 'C');

  // Satellite events & sub-workshops -> MUST NOT be confirmed
  const sat = matcher.matchVenue({
    dblpKey: 'conf/apnet/Sat25',
    booktitle: 'APNet 2025 Satellite Events',
    expectedType: 'conference',
  });
  assert.notEqual(sat.status, 'confirmed');
  assert.equal(sat.rank, null);

  const subWk = matcher.matchVenue({
    dblpKey: 'conf/iwqos/Sub25',
    booktitle: 'IWQoS Workshop on Embedded AI',
    expectedType: 'conference',
  });
  assert.notEqual(subWk.status, 'confirmed');
  assert.equal(subWk.rank, null);
});

test('P0-3: Google Scholar multi-hyphen parser preserves Workshop/Posters & mid-string "..." truncation', () => {
  const ctx = { globalThis: {}, location: { hostname: 'scholar.google.com' } };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/adapters/google-scholar.js'), 'utf-8'), ctx);
  const { parseScholarMetaLine } = ctx.__SCHOLAR_TRIAGE__.Adapters[0];

  const infocomWk = parseScholarMetaLine(
    'A Author - IEEE INFOCOM 2025 - IEEE Conference on Computer Communications Workshops (INFOCOM WKSHPS), 2025 - IEEE'
  );
  assert.match(infocomWk.venue, /Workshops/i);
  assert.notEqual(matcher.matchVenue(infocomWk).status, 'confirmed');

  const sigcommPoster = parseScholarMetaLine('A Author - SIGCOMM - Posters and Demos, 2024 - ACM');
  assert.match(sigcommPoster.venue, /Posters/i);
  assert.notEqual(matcher.matchVenue(sigcommPoster).status, 'confirmed');

  const midEllipsis = parseScholarMetaLine('A Author - Proceedings of the ACM SIGCOMM... 2024, 2024 - ACM');
  assert.equal(midEllipsis.truncated, true);
  assert.notEqual(matcher.matchVenue(midEllipsis).status, 'confirmed');
});

test('P1-2: arXiv parser rejects negated Comments and handles non-CCF Journal-ref & publishedDoi', () => {
  const negated = resolveArxivOffline(
    { comments: 'Not accepted to ACM SIGCOMM 2025. Submitted to IEEE INFOCOM 2026.' },
    matcher
  );
  assert.equal(negated.match.status, 'unknown');

  const nonCcfJref = resolveArxivOffline({ journalRef: 'IEEE Access, 2025' }, matcher);
  assert.equal(nonCcfJref.match.rank, null);
  assert.equal(nonCcfJref.match.displayLabel, '已提供出版信息');

  const taiJref = resolveArxivOffline(
    { journalRef: 'IEEE Transactions on Artificial Intelligence, 2025' },
    matcher
  );
  assert.notEqual(taiJref.match.status, 'confirmed');
  assert.equal(taiJref.match.rank, null);

  const onlyDoi = resolveArxivOffline({ publishedDoi: '10.1109/TNET.2025.999999' }, matcher);
  assert.equal(onlyDoi.match.displayLabel, '已关联出版 DOI');
});

test('P0-6 & P2-4: Same title with different DOIs NEVER merge; DBLP/IEEE IDs persist short titles', () => {
  const store = createEmptyReadingStore();
  upsertReadingState(
    store,
    { title: 'Introduction to Machine Learning', doi: '10.1234/one' },
    { read: true },
    1000
  );

  // Lookup second DOI before writing MUST NOT inherit first paper's read state!
  const before = findReadingRecord(store, {
    title: 'Introduction to Machine Learning',
    doi: '10.1234/two',
  });
  assert.equal(before, null);

  upsertReadingState(
    store,
    { title: 'Introduction to Machine Learning', doi: '10.1234/two' },
    { read: false },
    2000
  );
  assert.equal(Object.keys(store.records).length, 2);
  assert.equal(findReadingRecord(store, { doi: '10.1234/one' }).read, true);
  assert.equal(findReadingRecord(store, { doi: '10.1234/two' }).read, false);

  // Short title "ResNet" without strong key returns null; WITH ieeeDocId persists!
  assert.equal(upsertReadingState(store, { title: 'ResNet' }, { read: true }, 1000), null);
  const resnet = upsertReadingState(
    store,
    { title: 'ResNet', ieeeDocId: '7780459' },
    { read: true },
    1000
  );
  assert.ok(resnet);
  assert.equal(findReadingRecord(store, { url: 'https://ieeexplore.ieee.org/document/7780459' }).read, true);
});

test('P0-5: Lossless Export/Import preserves all aliases & timestamps and refuses malformed backups', () => {
  const store = createEmptyReadingStore();
  upsertReadingState(store, { title: 'Old Preprint Title For Satellite Routing', arxivId: '2501.00001' }, { visited: true }, 1000);
  upsertReadingState(
    store,
    { title: 'Final Published Title For Satellite Routing', arxivId: '2501.00001', doi: '10.1109/TNET.2025.1' },
    { visited: true },
    2000
  );
  upsertReadingState(store, { doi: '10.1109/TNET.2025.1' }, { read: true }, 3000);

  const exported = structuredClone(store);
  const origRec = Object.values(exported.records)[0];
  assert.equal(origRec.keys.length, 4);

  // Import into empty store -> 100% lossless!
  const { store: restored } = reconcileImportStore(createEmptyReadingStore(), exported);
  const resRec = Object.values(restored.records)[0];
  assert.equal(resRec.keys.length, 4);
  assert.equal(resRec.firstVisitedAt, 1000);
  assert.equal(resRec.lastVisitedAt, 2000);
  assert.equal(resRec.readAt, 3000);
  assert.equal(resRec.read, true);

  // Importing an older unread backup MUST NOT overwrite newer read: true or regress lastVisitedAt!
  const olderBackup = {
    version: 2,
    records: {
      old: {
        id: 'old',
        title: 'Old Preprint Title For Satellite Routing',
        url: '',
        keys: ['arxiv:2501.00001'],
        visited: true,
        read: false,
        firstVisitedAt: 1500,
        lastVisitedAt: 1500,
        readAt: null,
        readUpdatedAt: 1500,
      },
    },
  };
  const { store: afterOld } = reconcileImportStore(restored, olderBackup);
  const finalRec = Object.values(afterOld.records)[0];
  assert.equal(finalRec.firstVisitedAt, 1000);
  assert.equal(finalRec.lastVisitedAt, 2000);
  assert.equal(finalRec.read, true);

  // Reject malformed payloads
  assert.throws(() => reconcileImportStore(restored, { version: 1, records: [] }));
  assert.throws(() =>
    reconcileImportStore(restored, {
      version: 1,
      records: { x: { keys: ['doi:10.1/a'], visited: 'false', read: false } },
    })
  );
  assert.throws(() =>
    reconcileImportStore(restored, {
      version: 1,
      records: { x: { keys: [1], visited: true, read: false } },
    })
  );
});

test('P0-4 & P1-6: SW queue recovers after quota failure, serializes saveSettings, blocks content-script admin calls', async () => {
  const mem = {};
  let failNextSet = true;
  let setCalls = 0;

  globalThis.chrome = {
    runtime: {
      id: 'ext-test-id',
      getURL: (p) => `chrome-extension://ext-test-id/${p}`,
      onMessage: { addListener() {} },
    },
    storage: {
      local: {
        QUOTA_BYTES: 10 * 1024 * 1024,
        async get(key) {
          return { [key]: mem[key] };
        },
        async set(obj) {
          setCalls++;
          if (failNextSet) {
            failNextSet = false;
            throw new Error('QUOTA_BYTES quota exceeded');
          }
          Object.assign(mem, obj);
        },
        async getBytesInUse() {
          return JSON.stringify(mem).length;
        },
      },
    },
  };

  const bg = await import('../src/background.js');
  const storageMod = await import('../src/core/storage.js');

  const contentSender = { id: 'ext-test-id', tab: { id: 7 }, url: 'https://dblp.org/' };
  const optionsSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/src/options.html' };

  // 1. First write throws quota error
  await assert.rejects(() =>
    bg.handleMessage(
      { type: 'MARK_VISITED', item: { doi: '10.1109/TNET.2025.1', title: 'First Paper Title' } },
      contentSender
    )
  );
  // 2. Second write MUST recover and succeed without restarting SW!
  const res2 = await bg.handleMessage(
    { type: 'MARK_VISITED', item: { doi: '10.1109/TNET.2025.2', title: 'Second Paper Title' } },
    contentSender
  );
  assert.equal(res2.ok, true);
  assert.equal(res2.reading.visited, true);
  assert.ok(setCalls >= 2);

  // 3. Content script MUST be rejected from admin actions (SAVE_SETTINGS / CLEAR_READING)
  const blocked = await bg.handleMessage({ type: 'CLEAR_READING' }, contentSender);
  assert.equal(blocked.ok, false);
  const blockedSave = await bg.handleMessage({ type: 'SAVE_SETTINGS', patch: { enabled: false } }, contentSender);
  assert.equal(blockedSave.ok, false);

  // 4. Concurrent saveSettings MUST NOT lose either update
  await Promise.all([
    storageMod.saveSettings({ enabled: false }),
    storageMod.saveSettings({ autoTranslateWhenReady: true }),
  ]);
  const s = await storageMod.loadSettings();
  assert.equal(s.enabled, false);
  assert.equal(s.autoTranslateWhenReady, true);

  // 5. Unidentifiable short title returns ok: false
  const unid = await bg.handleMessage({ type: 'TOGGLE_READ', item: { title: 'ResNet' } }, contentSender);
  assert.equal(unid.ok, false);
  assert.equal(unid.unidentifiable, true);

  // 6. Corrupted store (missing keyIndex) auto-rebuilds without data loss; totally broken store refuses overwrite
  mem.cs_reading_v1 = {
    version: 1,
    records: {
      'doi:10.1109/tnet.2025.2': {
        id: 'doi:10.1109/tnet.2025.2',
        title: 'Second Paper Title',
        url: '',
        keys: ['doi:10.1109/tnet.2025.2'],
        visited: true,
        read: true,
        firstVisitedAt: 100,
        lastVisitedAt: 100,
        readAt: 100,
      },
    },
  };
  const rebuilt = await storageMod.loadReadingStore();
  assert.equal(rebuilt.keyIndex['doi:10.1109/tnet.2025.2'], 'doi:10.1109/tnet.2025.2');

  mem.cs_reading_v1 = 'CORRUPTED_STRING';
  await assert.rejects(() => storageMod.loadReadingStore(), storageMod.CorruptedReadingStoreError);
  const rawExp = await bg.handleMessage({ type: 'EXPORT_RAW_READING' }, optionsSender);
  assert.equal(rawExp.ok, true);
  assert.equal(rawExp.data, 'CORRUPTED_STRING');
});

test('P1-7 & P1-5: Canonical DOI never double-prefixes; EdgeTranslator reports failure when all translates throw', async () => {
  const bCtx = { globalThis: {}, URL };
  bCtx.globalThis = bCtx;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/ui/badges.js'), 'utf-8'), bCtx);
  const { canonicalPaperUrl } = bCtx.__SCHOLAR_TRIAGE__.Badges;
  assert.equal(
    canonicalPaperUrl({ doi: 'https://doi.org/10.48550/arXiv.2601.00001' }),
    'https://doi.org/10.48550/arXiv.2601.00001'
  );

  const tCtx = {
    globalThis: {},
    chrome: { runtime: { async sendMessage() { return { ok: true, translations: {} }; } } },
    Translator: {
      async availability() { return 'available'; },
      async create() {
        return {
          async translate() { throw new Error('model crashed'); },
        };
      },
    },
  };
  tCtx.globalThis = tCtx;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/translator/edge-translator.js'), 'utf-8'), tCtx);
  const trRes = await tCtx.__SCHOLAR_TRIAGE__.EdgeTranslator.translateTitles(
    [
      { paperId: 'p1', title: 'Attention Is All You Need' },
      { paperId: 'p2', title: 'Congestion Control in LEO Satellite Networks' },
    ],
    { allowDownload: true }
  );
  assert.equal(trRes.ok, false);
  assert.equal(trRes.failedCount, 2);
});
