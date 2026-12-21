/**
 * Astra Round 2 Cross-Catalog Collision, SCI/JCST Disambiguation & Warning Tests
 * Covers: P0-1, P0-5, P1-1, P1-3, P2-5, P2-6.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { CnJournalMatcher } from '../src/core/cn-matcher.js';
import { CCFMatcher } from '../src/core/matcher.js';
import { isValidIssnChecksum, SciMatcher } from '../src/core/sci-matcher.js';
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

test('P0-1: Real SCI journals colliding with CCF acronyms NEVER get misclassified as CCF (full 22k+ sweep)', () => {
  // Specific Astra P0-1 real SCI journal collisions
  const collisions = [
    { venue: 'IEEE Micro', issns: ['0272-1732'] },
    { venue: 'IEEE Micro', issns: [] },
    { venue: 'AI', issns: ['2673-2688'], expectedType: 'journal' },
    { venue: 'AI', issns: [] },
    { venue: 'HEALTH', issns: ['1363-4593'] },
    { venue: 'SPIN', issns: ['2010-3247'] },
    { venue: 'IoT', issns: ['2624-831X'] },
  ];
  for (const c of collisions) {
    const u = resolveVenueUnified(c, matchers);
    assert.notEqual(
      u.match.status,
      'confirmed',
      `Real SCI journal "${c.venue}" falsely confirmed CCF: ${JSON.stringify(u.match)}`
    );
    assert.equal(u.match.rank, null);
  }

  // IEEE Micro MUST still receive its real SCI journal rating (CAS 3 / JCR Q2)!
  const ieeeMicro = resolveVenueUnified({ venue: 'IEEE Micro' }, matchers);
  assert.equal(ieeeMicro.match.status, 'unknown');
  assert.ok(ieeeMicro.sci);
  assert.equal(ieeeMicro.sci.casTier, 3);
  assert.equal(ieeeMicro.sci.jcrQuartile, 'Q2');

  // Sweep ALL 22,466 SCI journals through CCFMatcher: ZERO Stage 3 abbr confirmations allowed!
  let abbrFalsePositives = [];
  for (const j of sciData.journals) {
    const res = ccfMatcher.matchVenue({ venue: j.n, issns: j.i || [] });
    if (res.status === 'confirmed' && res.matchSource.startsWith('abbr')) {
      abbrFalsePositives.push({ sci: j.n, ccf: res.venue?.abbr, ccfFull: res.venue?.fullName });
    }
  }
  assert.deepEqual(abbrFalsePositives, [], `SCI->CCF abbr collisions found: ${JSON.stringify(abbrFalsePositives)}`);
});

test('P0-5: Duplicate-name JCST never produces Frankenstein badges across Argentine ESCI & Chinese SCIE', () => {
  // Without ISSN: MUST refuse arbitrary first-hit mixing!
  const noIssn = resolveVenueUnified({ venue: 'Journal of Computer Science and Technology' }, matchers);
  assert.notEqual(noIssn.match.status, 'confirmed');
  assert.equal(noIssn.match.rank, null);
  assert.equal(noIssn.sci, null);
  assert.equal(noIssn.cn, null);

  // With Argentine ESCI ISSN (1666-6046): SCI only (Q4 IF 0.7), ZERO CCF-B, ZERO T1!
  const argJcst = resolveVenueUnified(
    {
      venue: 'Journal of Computer Science & Technology',
      issns: ['1666-6046'],
      expectedType: 'journal',
    },
    matchers
  );
  assert.equal(argJcst.match.rank, null);
  assert.equal(argJcst.cn, null);
  assert.ok(argJcst.sci);
  assert.equal(argJcst.sci.jcrQuartile, 'Q4');
  assert.equal(argJcst.sci.jcrIf, 0.7);

  // With Chinese SCIE ISSN (1000-9000): CCF-B + CCF高质量 T1 + CAS 4 + JCR Q3 IF 1.3!
  const cnJcst = resolveVenueUnified(
    {
      venue: 'Journal of Computer Science and Technology',
      issns: ['1000-9000'],
      expectedType: 'journal',
    },
    matchers
  );
  assert.equal(cnJcst.match.status, 'confirmed');
  assert.equal(cnJcst.match.rank, 'B');
  assert.equal(cnJcst.cn?.tier, 'T1');
  assert.ok(cnJcst.sci);
  assert.equal(cnJcst.sci.jcrQuartile, 'Q3');
  assert.equal(cnJcst.sci.jcrIf, 1.3);
});

test('P1-1 & P1-3: Non-journal parenthetical qualifiers & ISSN/Name conflicts produce ZERO SCI/Warning badges', () => {
  const nonJournalCases = [
    'Nature (Conference Proceedings)',
    'Science (Book Review)',
    'IEEE Access (Workshop)',
    'Nature 中文版',
    'Fuel (Conference)',
    'Wireless Personal Communications (Workshop)',
  ];
  for (const venue of nonJournalCases) {
    const u = resolveVenueUnified({ venue }, matchers);
    assert.equal(u.sci, null, `Non-journal "${venue}" falsely got SCI: ${JSON.stringify(u.sci)}`);
    assert.equal(u.warning, null, `Non-journal "${venue}" falsely got Warning: ${JSON.stringify(u.warning)}`);
  }

  // Sweep ALL 29 warning journals with (Workshop) and (Conference) -> 0/29 warnings!
  let warnFp = 0;
  for (const e of warnData.entries) {
    if (warningMatcher.match({ journal: `${e.name} (Workshop)` })) warnFp++;
    if (warningMatcher.match({ journal: `${e.name} (Conference)` })) warnFp++;
  }
  assert.equal(warnFp, 0, `Warning false positives on Workshop/Conference suffix: ${warnFp}`);

  // P1-3: Conflicting multi-ISSN (Nature + Wireless Personal Communications) -> BOTH SCI & Warning refused!
  const multiIssn = resolveVenueUnified(
    {
      journal: 'Nature',
      issns: ['0028-0836', '0929-6212'],
      expectedType: 'journal',
    },
    matchers
  );
  assert.equal(multiIssn.sci, null);
  assert.equal(multiIssn.warning, null);

  // P1-3: Single mismatched ISSN (Nature + 0929-6212) -> refused!
  const mismatchedIssn = resolveVenueUnified(
    {
      journal: 'Nature',
      issns: ['0929-6212'],
      expectedType: 'journal',
    },
    matchers
  );
  assert.equal(mismatchedIssn.sci, null);
  assert.equal(mismatchedIssn.warning, null);
});

test('P2-5 & P2-6: ISO 3297 ISSN checksum guard & IF <0.1 bound preservation', () => {
  assert.equal(isValidIssnChecksum('0028-0836'), true);
  assert.equal(isValidIssnChecksum('1553-877X'), true);
  assert.equal(isValidIssnChecksum('2254-8854'), false);
  assert.equal(isValidIssnChecksum('2576-989X'), false);
  assert.equal(isValidIssnChecksum('2016-8261'), false);

  // Invalid-checksum ISSNs must not resolve via byIssn
  assert.equal(sciMatcher.matchJournal({ issns: ['2254-8854'] }), null);
  assert.equal(sciMatcher.matchJournal({ issns: ['2576-989X'] }), null);

  // Check IF `<0.1` entries preserve `jcrIfLt: true`
  const ltEntry = sciData.journals.find((j) => j.fl === 1);
  assert.ok(ltEntry, 'Expected at least one `<0.1` IF journal in local SCI dataset');
  const hit = sciMatcher.matchJournal({ issns: ltEntry.i, journal: ltEntry.n });
  assert.ok(hit);
  assert.equal(hit.jcrIfLt, true);
});
