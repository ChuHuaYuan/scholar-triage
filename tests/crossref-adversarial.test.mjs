/**
 * Astra Round 2 Adversarial CrossRef Verification, Work-Type Whitelist, Caching, Rate-Limiter & BibTeX Tests
 * Covers: P0-3, P0-4, P1-8, P1-9, P2-1, P2-2, P2-3, P2-14.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { CnJournalMatcher } from '../src/core/cn-matcher.js';
import {
  _resetRateLimiterForTest,
  buildArxivBibtex,
  computeTitleSimilarity,
  isValidBibtex,
  lookupCrossrefPaper,
  makeCrossrefCacheKey,
  selectVerifiedCrossrefCandidate,
} from '../src/core/crossref.js';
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

test('P0-3: CrossRef candidate verifier rejects wrong author, Smithson substring, Part I/V, ties & DOI conflict', () => {
  // 1. Same title, DIFFERENT first author -> REJECTED even when sim === 1.0!
  assert.equal(
    selectVerifiedCrossrefCandidate(
      { title: 'Deep Learning: A Survey', firstAuthorSurname: 'Smith', year: 2024 },
      [
        {
          DOI: '10.1000/jones',
          title: ['Deep Learning: A Survey'],
          'container-title': ['Nature'],
          ISSN: ['0028-0836'],
          type: 'journal-article',
          issued: { 'date-parts': [[2024]] },
          author: [{ family: 'Jones', given: 'Bob' }],
        },
      ]
    ),
    null
  );

  // 2. Substring surname collision (Smith vs Smithson) & second-author sneak-in -> REJECTED!
  assert.equal(
    selectVerifiedCrossrefCandidate(
      { title: 'Scalable Congestion Control for LEO Networks', firstAuthorSurname: 'Smith', year: 2024 },
      [
        {
          DOI: '10.1000/smithson',
          title: ['Scalable Congestion Control for LEO Networks'],
          'container-title': ['IEEE/ACM Transactions on Networking'],
          ISSN: ['1063-6692'],
          type: 'journal-article',
          issued: { 'date-parts': [[2024]] },
          author: [
            { family: 'Brown', given: 'Alice' },
            { family: 'Smithson', given: 'Carl' },
          ],
        },
      ]
    ),
    null
  );

  // 3. Part I vs Part V -> similarity MUST be 0 & candidate REJECTED!
  assert.equal(
    computeTitleSimilarity('Network Routing in Space Part I', 'Network Routing in Space Part V'),
    0
  );
  assert.equal(
    selectVerifiedCrossrefCandidate(
      { title: 'Network Routing in Space Part I', firstAuthorSurname: 'Lee', year: 2023 },
      [
        {
          DOI: '10.1000/part5',
          title: ['Network Routing in Space Part V'],
          'container-title': ['IEEE Transactions on Mobile Computing'],
          ISSN: ['1536-1233'],
          type: 'journal-article',
          issued: { 'date-parts': [[2023]] },
          author: [{ family: 'Lee', given: 'J.' }],
        },
      ]
    ),
    null
  );

  // 4. Generic single-word title / missing year+author on short title -> REJECTED!
  assert.equal(
    selectVerifiedCrossrefCandidate({ title: 'Introduction', year: 2020 }, [
      {
        DOI: '10.1000/book',
        title: ['Introduction'],
        'container-title': ['Nature'],
        type: 'book',
        issued: { 'date-parts': [[2020]] },
      },
    ]),
    null
  );
  assert.equal(
    selectVerifiedCrossrefCandidate({ title: 'Deep Learning: A Survey' }, [
      {
        DOI: '10.1000/anon',
        title: ['Deep Learning: A Survey'],
        'container-title': ['Nature'],
        type: 'journal-article',
      },
    ]),
    null
  );

  // 5. Same title, same container, TWO different DOIs tied -> REJECTED!
  assert.equal(
    selectVerifiedCrossrefCandidate(
      { title: 'Satellite Routing Architecture for Mega-Constellations', firstAuthorSurname: 'Wang', year: 2024 },
      [
        {
          DOI: '10.1000/doi-a',
          title: ['Satellite Routing Architecture for Mega-Constellations'],
          'container-title': ['IEEE Transactions on Mobile Computing'],
          ISSN: ['1536-1233'],
          type: 'journal-article',
          issued: { 'date-parts': [[2024]] },
          author: [{ family: 'Wang' }],
        },
        {
          DOI: '10.1000/doi-b',
          title: ['Satellite Routing Architecture for Mega-Constellations'],
          'container-title': ['IEEE Transactions on Mobile Computing'],
          ISSN: ['1536-1233'],
          type: 'journal-article',
          issued: { 'date-parts': [[2024]] },
          author: [{ family: 'Wang' }],
        },
      ]
    ),
    null
  );

  // 6. Known card DOI conflicts with CrossRef candidate DOI -> REJECTED!
  assert.equal(
    selectVerifiedCrossrefCandidate(
      {
        title: 'Satellite Routing Architecture for Mega-Constellations',
        firstAuthorSurname: 'Wang',
        year: 2024,
        doi: '10.1109/REAL.2024.1',
      },
      [
        {
          DOI: '10.1109/WRONG.2024.9',
          title: ['Satellite Routing Architecture for Mega-Constellations'],
          'container-title': ['IEEE Transactions on Mobile Computing'],
          ISSN: ['1536-1233'],
          type: 'journal-article',
          issued: { 'date-parts': [[2024]] },
          author: [{ family: 'Wang' }],
        },
      ]
    ),
    null
  );

  // 7. HTML entities &#38; and &quot; decoded properly (P2-3)
  const decoded = selectVerifiedCrossrefCandidate(
    {
      title: 'Satellite communications in the new space era: A survey and future challenges',
      firstAuthorSurname: 'Kodheli',
      year: 2020,
    },
    [
      {
        DOI: '10.1109/COMST.2020.3028247',
        title: ['Satellite Communications in the New Space Era: A Survey and Future Challenges'],
        'container-title': ['IEEE Communications Surveys &#38; Tutorials'],
        ISSN: ['1553-877X'],
        type: 'journal-article',
        issued: { 'date-parts': [[2020]] },
        author: [{ family: 'Kodheli' }],
      },
    ]
  );
  assert.ok(decoded);
  assert.equal(decoded.containerTitle, 'IEEE Communications Surveys & Tutorials');
});

test('P0-4: Strict CrossRef work-type whitelist blocks book, book-chapter, posted-content, journal-issue', () => {
  const blockedTypes = [
    { rawType: 'book', venue: 'Nature', issns: ['0028-0836'] },
    { rawType: 'book-chapter', venue: 'IEEE INFOCOM', issns: [] },
    { rawType: 'posted-content', venue: 'Wireless Personal Communications', issns: ['0929-6212'] },
    { rawType: 'book-chapter', venue: 'Fuel', issns: ['0016-2361'] },
    { rawType: 'journal-issue', venue: 'Nature', issns: ['0028-0836'] },
    { rawType: '', venue: 'Nature', issns: ['0028-0836'] },
  ];
  for (const c of blockedTypes) {
    const u = resolveVenueUnified({ ...c, fromCrossref: true }, matchers);
    assert.equal(u.match.rank, null, `Blocked CrossRef type ${c.rawType} got CCF: ${JSON.stringify(u.match)}`);
    assert.equal(u.sci, null, `Blocked CrossRef type ${c.rawType} got SCI: ${JSON.stringify(u.sci)}`);
    assert.equal(u.cn, null, `Blocked CrossRef type ${c.rawType} got CN: ${JSON.stringify(u.cn)}`);
    assert.equal(u.warning, null, `Blocked CrossRef type ${c.rawType} got Warning: ${JSON.stringify(u.warning)}`);
  }

  // proceedings-article + ZTE Communications MUST NOT get Chinese/English journal T2!
  const procZte = resolveVenueUnified(
    { rawType: 'proceedings-article', venue: 'ZTE Communications', issns: ['1673-5188'], fromCrossref: true },
    matchers
  );
  assert.equal(procZte.cn, null);
  assert.equal(procZte.sci, null);
  assert.equal(procZte.warning, null);
});

test('P1-8 & P1-9: CrossRef cache keys separate authors, transient errors not cached, concurrency <= 2', async () => {
  const kSmith = makeCrossrefCacheKey({ title: 'Deep Learning: A Survey', year: 2024, firstAuthorSurname: 'Smith' });
  const kJones = makeCrossrefCacheKey({ title: 'Deep Learning: A Survey', year: 2024, firstAuthorSurname: 'Jones' });
  assert.notEqual(kSmith, kJones);
  assert.ok(kSmith.startsWith('cr2:'));

  // Transient network failure returns status='transient_error' (not 'verified_miss')
  _resetRateLimiterForTest();
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => {
      throw new Error('ECONNRESET');
    };
    const errRes = await lookupCrossrefPaper({
      title: 'Transient Network Test Paper Title Example',
      year: 2025,
      firstAuthorSurname: 'Chen',
    });
    assert.equal(errRes.status, 'transient_error');
    assert.equal(errRes.data, null);

    // Concurrency cap test: launch 6 distinct lookups concurrently -> active peak MUST stay <= 2!
    _resetRateLimiterForTest();
    let active = 0;
    let peakActive = 0;
    globalThis.fetch = async () => {
      active++;
      peakActive = Math.max(peakActive, active);
      await new Promise((r) => setTimeout(r, 40));
      active--;
      return {
        ok: true,
        status: 200,
        async json() {
          return { message: { items: [] } };
        },
      };
    };
    await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        lookupCrossrefPaper({
          title: `Concurrent Queue Verification Paper Number ${i} Title`,
          year: 2024,
          firstAuthorSurname: `Author${i}`,
        })
      )
    );
    assert.ok(peakActive <= 2, `Expected peak concurrency <= 2, got ${peakActive}`);
  } finally {
    globalThis.fetch = origFetch;
    _resetRateLimiterForTest();
  }
});

test('P2-1 & P2-2: Strict BibTeX validation & arXiv URL/unknown-year hygiene', () => {
  assert.equal(isValidBibtex('@article{this is just an error}'), false);
  assert.equal(isValidBibtex('@article{foo2025,\n  title={Missing closing brace\n}'), false);
  assert.equal(
    isValidBibtex('@article{foo2025,\n  title={Test Paper},\n  year={2025},\n  doi={10.1234/wrong}\n}', '10.1234/expected'),
    false
  );
  assert.equal(
    isValidBibtex('@article{foo2025,\n  title={Test Paper},\n  year={2025},\n  doi={10.1234/expected}\n}', '10.1234/expected'),
    true
  );

  // Full arXiv PDF URL normalized to bare ID, and unknown year omitted (not fabricated current year!)
  const bibPdf = buildArxivBibtex({
    arxivId: 'https://arxiv.org/pdf/2401.12345v2.pdf',
    title: 'Sample Paper',
    year: null,
  });
  assert.match(bibPdf, /eprint=\{2401\.12345\}/);
  assert.match(bibPdf, /year=\{2024\}/);

  const bibOldNoYear = buildArxivBibtex({
    arxivId: 'https://arxiv.org/abs/cs/0601001v1',
    title: 'Legacy Preprint',
    year: null,
  });
  assert.match(bibOldNoYear, /eprint=\{cs\/0601001\}/);
  assert.ok(!/year=/.test(bibOldNoYear), `Must not fabricate year when unknown: ${bibOldNoYear}`);
});
