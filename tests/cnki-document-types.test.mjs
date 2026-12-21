/**
 * Astra Round 2 CNKI Document Types, Bilingual Editions, Missing Catalog Entry & Scholar Books/Patents Tests
 * Covers: P1-2, P1-4, P1-5.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { CnJournalMatcher } from '../src/core/cn-matcher.js';
import { CCFMatcher } from '../src/core/matcher.js';
import { SciMatcher } from '../src/core/sci-matcher.js';
import { resolveVenueUnified } from '../src/core/venue-resolver.js';
import { WarningMatcher } from '../src/core/warning-matcher.js';
import { loadSciDataOrFixture } from './helpers/load-sci-fixture.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const ccfData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ccf-2026.json'), 'utf-8'));
const { data: sciData } = loadSciDataOrFixture(ROOT);
const cnData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cn-journals.json'), 'utf-8'));
const warnData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/warning-journals.json'), 'utf-8'));

const sciMatcher = new SciMatcher(sciData);
const ccfMatcher = new CCFMatcher(ccfData, { externalJournalNames: sciMatcher.getJournalNameSet() });
const cnMatcher = new CnJournalMatcher(cnData);
const warningMatcher = new WarningMatcher(warnData);
const matchers = { ccfMatcher, sciMatcher, cnMatcher, warningMatcher };

test('P1-5: CCF 2025 Chinese high-quality journal catalog checksum & complete 68-entry counts (incl. 中国图象图形学报)', () => {
  const actualHash = 'sha256:' + crypto.createHash('sha256').update(Buffer.from(JSON.stringify(cnData.journals), 'utf-8')).digest('hex');
  assert.equal(cnData.meta.checksum, actualHash);
  assert.equal(cnData.journals.length, 68);
  assert.deepEqual(
    { T1: cnData.meta.counts.T1, T2: cnData.meta.counts.T2, T3: cnData.meta.counts.T3 },
    { T1: 19, T2: 22, T3: 27 }
  );

  // Formerly missing T2 journal now matches cleanly!
  const jig = cnMatcher.match({ journal: '中国图象图形学报', expectedType: 'journal' });
  assert.ok(jig);
  assert.equal(jig.tier, 'T2');
  assert.equal(jig.lang, 'zh');

  // Official English names for T1 journals
  assert.equal(cnMatcher.match({ journal: 'Science China Information Sciences' })?.tier, 'T1');
  assert.equal(cnMatcher.match({ journal: 'IEEE/CAA Journal of Automatica Sinica' })?.tier, 'T1');
});

test('P1-4: CNKI excludes dissertations/conferences/newspapers & separates English vs Chinese editions', () => {
  const ctx = { globalThis: {}, location: { hostname: 'kns.cnki.net', pathname: '/kns8s/defaultresult/index' } };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/adapters/cnki.js'), 'utf-8'), ctx);
  const { classifyCnkiDocType, detectJournalLangHint } = ctx.__SCHOLAR_TRIAGE__.Adapters[0];

  // CDFD dissertation with colliding source "软件学报" -> workType='dissertation' -> ZERO journal tier!
  const diss = classifyCnkiDocType('https://kns.cnki.net/kcms2/article/abstract?dbcode=CDFD&filename=X', '博士', '软件学报');
  assert.equal(diss.workType, 'dissertation');
  assert.equal(resolveVenueUnified({ journal: '软件学报', ...diss }, matchers).cn, null);

  // CPFD conference -> workType='conference' -> ZERO journal tier!
  const conf = classifyCnkiDocType('https://kns.cnki.net/kcms2/article/abstract?dbcode=CPFD&filename=Y', '会议', '计算机学报（会议论文集）');
  assert.equal(conf.workType, 'conference');
  assert.equal(resolveVenueUnified({ journal: '计算机学报（会议论文集）', ...conf }, matchers).cn, null);

  // CCND newspaper -> workType='newspaper' -> ZERO journal tier!
  const news = classifyCnkiDocType('https://kns.cnki.net/kcms2/article/abstract?dbcode=CCND&filename=Z', '报纸', '计算机科学');
  assert.equal(news.workType, 'newspaper');
  assert.equal(resolveVenueUnified({ journal: '计算机科学', ...news }, matchers).cn, null);

  // Bilingual ZTE editions on CNKI:
  // "中兴通讯技术（英文版）" & "中兴通讯技术（英文）" -> English T2 (NEVER Chinese T3!)
  assert.equal(detectJournalLangHint('中兴通讯技术（英文版）'), 'en');
  assert.equal(detectJournalLangHint('ZTE Communications'), 'en');
  assert.equal(detectJournalLangHint('中兴通讯技术'), 'zh');

  const zteEn1 = cnMatcher.match({ journal: '中兴通讯技术（英文版）', expectedType: 'journal' });
  assert.equal(zteEn1?.tier, 'T2');
  assert.equal(zteEn1?.lang, 'en');

  const zteEn2 = cnMatcher.match({ journal: '中兴通讯技术（英文）', expectedType: 'journal' });
  assert.equal(zteEn2?.tier, 'T2');
  assert.equal(zteEn2?.lang, 'en');

  // ASCII English title even if caller passed langHint='zh' -> English T2!
  const zteEn3 = cnMatcher.match({ journal: 'ZTE Communications', langHint: 'zh', expectedType: 'journal' });
  assert.equal(zteEn3?.tier, 'T2');
  assert.equal(zteEn3?.lang, 'en');

  // Chinese edition -> T3
  const zteZh = cnMatcher.match({ journal: '中兴通讯技术', langHint: 'zh', expectedType: 'journal' });
  assert.equal(zteZh?.tier, 'T3');
  assert.equal(zteZh?.lang, 'zh');

  // Conference named "Cybersecurity" MUST NOT hit T1 journal!
  assert.equal(cnMatcher.match({ journal: 'Cybersecurity', expectedType: 'conference' }), null);
});

test('P1-2: Google Scholar [图书] / [BOOK] / [专利] work types are preserved and excluded from journal/conference ratings', () => {
  const ctx = { globalThis: {}, location: { hostname: 'scholar.google.com' } };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/adapters/google-scholar.js'), 'utf-8'), ctx);
  const { extractTitleAndWorkType } = ctx.__SCHOLAR_TRIAGE__.Adapters[0];

  function mockRt(tagText, linkText) {
    return {
      textContent: `${tagText} ${linkText}`,
      querySelectorAll(sel) {
        if (sel.includes('.gs_ct1')) return tagText ? [{ textContent: tagText }] : [];
        return [];
      },
      querySelector(sel) {
        if (sel === 'a') return { textContent: linkText };
        return null;
      },
    };
  }

  const bookZh = extractTitleAndWorkType(mockRt('[图书]', 'Remote Sensing Handbook'), 'books.google.com', 'Nature');
  assert.equal(bookZh.workType, 'book');
  assert.equal(bookZh.title, 'Remote Sensing Handbook');
  const bookResolved = resolveVenueUnified({ venue: 'Nature', workType: bookZh.workType }, matchers);
  assert.equal(bookResolved.sci, null);
  assert.equal(bookResolved.match.rank, null);

  const patentZh = extractTitleAndWorkType(mockRt('[专利]', 'Satellite Antenna System'), 'patents.google.com', 'Science');
  assert.equal(patentZh.workType, 'patent');
  assert.equal(resolveVenueUnified({ venue: 'Science', workType: patentZh.workType }, matchers).sci, null);

  const bookEn = extractTitleAndWorkType(mockRt('[BOOK]', 'Microprocessor Architecture'), '', 'IEEE Micro');
  assert.equal(bookEn.workType, 'book');
  assert.equal(resolveVenueUnified({ venue: 'IEEE Micro', workType: bookEn.workType }, matchers).match.rank, null);
  assert.equal(resolveVenueUnified({ venue: 'IEEE Micro', workType: bookEn.workType }, matchers).sci, null);

  // [PDF] is a format badge, NOT a book/patent -> stays normal paper!
  const pdfPaper = extractTitleAndWorkType(mockRt('[PDF]', 'Attention Is All You Need'), 'arxiv.org', 'NeurIPS');
  assert.equal(pdfPaper.workType, '');
});
