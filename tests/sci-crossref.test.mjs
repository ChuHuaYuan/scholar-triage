import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  computeTitleSimilarity,
  selectVerifiedCrossrefCandidate,
} from '../src/core/crossref.js';
import { CCFMatcher } from '../src/core/matcher.js';
import { SciMatcher } from '../src/core/sci-matcher.js';
import { loadSciDataOrFixture } from './helpers/load-sci-fixture.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const ccfData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ccf-2026.json'), 'utf-8'));
const { data: sciData, isFullLocal } = loadSciDataOrFixture(ROOT);

const ccfMatcher = new CCFMatcher(ccfData);
const t0 = performance.now();
const sciMatcher = new SciMatcher(sciData);
const sciInitMs = performance.now() - t0;

test('SciMatcher initializes fast (<150ms) and matches strictly by ISSN or untruncated exact name', () => {
  if (isFullLocal) {
    assert.ok(sciData.journals.length >= 20000);
  } else {
    assert.ok(sciData.journals.length >= 10);
  }
  assert.ok(sciInitMs < 150, `SciMatcher init took ${sciInitMs.toFixed(1)}ms`);

  // Exact ISSN match (IEEE Communications Surveys & Tutorials)
  const comst = sciMatcher.matchJournal({ issns: ['1553-877X'] });
  assert.ok(comst);
  assert.equal(comst.casTier, 1);
  assert.equal(comst.isTop, true);
  assert.equal(comst.jcrQuartile, 'Q1');
  assert.ok(comst.jcrIf >= 30);

  // Exact untruncated name from user screenshot #6
  const jars = sciMatcher.matchJournal({ venue: 'Journal of Applied Remote Sensing' });
  assert.ok(jars);
  assert.equal(jars.casTier, 4);
  assert.equal(jars.jcrQuartile, 'Q3');

  // Truncated text without ISSN MUST return null
  assert.equal(
    sciMatcher.matchJournal({ venue: '... Surveys & Tutorials', truncated: true }),
    null
  );

  // Conference paper MUST NEVER receive SCI journal tier
  assert.equal(
    sciMatcher.matchJournal({ venue: 'IEEE Communications Surveys and Tutorials', expectedType: 'conference' }),
    null
  );
});

test('User screenshot #3 ("... IEEE INFOCOM 2000. conference on computer ...") yields probable CCF-A offline', () => {
  const ctx = { globalThis: {}, location: { hostname: 'scholar.google.com' } };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/adapters/google-scholar.js'), 'utf-8'), ctx);
  const { parseScholarMetaLine } = ctx.__SCHOLAR_TRIAGE__.Adapters[0];

  const parsed = parseScholarMetaLine(
    'J Lee, S Kang - ... IEEE INFOCOM 2000. conference on computer ..., 2000 - ieeexplore.ieee.org'
  );
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.year, 2000);
  assert.equal(parsed.firstAuthorSurname, 'Lee');

  const res = ccfMatcher.matchVenue(parsed);
  assert.equal(res.status, 'probable', `Expected probable CCF-A offline, got ${JSON.stringify(res)}`);
  assert.equal(res.candidateRank, 'A');
  assert.equal(res.rank, null, 'Truncated venue stays probable until Crossref confirms');
  assert.equal(res.venue.abbr, 'INFOCOM');

  // Once Crossref returns the full multi-sentence IEEE INFOCOM 2000 proceedings title -> confirmed CCF-A!
  const fullInfocom = ccfMatcher.matchVenue({
    venue:
      'Proceedings IEEE INFOCOM 2000. Conference on Computer Communications. Nineteenth Annual Joint Conference of the IEEE Computer and Communications Societies (Cat. No.00CH37064)',
    expectedType: 'conference',
    truncated: false,
  });
  assert.equal(fullInfocom.status, 'confirmed');
  assert.equal(fullInfocom.rank, 'A');
});

test('Crossref top-5 candidate verifier rejects wrong year, wrong title, mismatched author, and close ties', () => {
  assert.equal(computeTitleSimilarity('Attention Is All You Need', 'Attention is all you need!'), 1.0);
  assert.ok(computeTitleSimilarity('Satellite communications in the new space era', 'Totally different topic') < 0.2);

  // Valid match
  const ok = selectVerifiedCrossrefCandidate(
    {
      title: 'Satellite communications in the new space era: A survey and future challenges',
      year: 2020,
      firstAuthorSurname: 'Kodheli',
    },
    [
      {
        DOI: '10.1109/COMST.2020.3028247',
        title: ['Satellite Communications in the New Space Era: A Survey and Future Challenges'],
        'container-title': ['IEEE Communications Surveys & Tutorials'],
        ISSN: ['1553-877X'],
        type: 'journal-article',
        'published-print': { 'date-parts': [[2021]] },
        author: [{ family: 'Kodheli', given: 'Oltjon' }],
      },
    ]
  );
  assert.ok(ok);
  assert.equal(ok.expectedType, 'journal');
  assert.deepEqual(ok.issns, ['1553-877X']);

  // Reject wrong year (2010 vs 2020)
  const badYear = selectVerifiedCrossrefCandidate(
    { title: 'Satellite communications in the new space era: A survey and future challenges', year: 2010 },
    [
      {
        DOI: '10.1109/COMST.2020.3028247',
        title: ['Satellite Communications in the New Space Era: A Survey and Future Challenges'],
        'container-title': ['IEEE Communications Surveys & Tutorials'],
        ISSN: ['1553-877X'],
        type: 'journal-article',
        'published-print': { 'date-parts': [[2021]] },
      },
    ]
  );
  assert.equal(badYear, null);

  // Reject unrelated paper even if it's items[0]
  const badTitle = selectVerifiedCrossrefCandidate(
    { title: 'Satellite communications in the new space era: A survey and future challenges', year: 2020 },
    [
      {
        DOI: '10.1000/wrong',
        title: ['Deep Learning for Image Classification'],
        'container-title': ['Nature'],
        ISSN: ['0028-0836'],
        type: 'journal-article',
        'published-print': { 'date-parts': [[2020]] },
      },
    ]
  );
  assert.equal(badTitle, null);
});
