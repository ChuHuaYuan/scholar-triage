/**
 * Astra Round 2 Adversarial CCF Negative Corpus & Track/arXiv Regression Tests
 * Covers: P0-2, P0-7, P1-6, P1-7.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveArxivOffline } from '../src/core/arxiv-parser.js';
import { CCFMatcher } from '../src/core/matcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ccfData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ccf-2026.json'), 'utf-8'));
const matcher = new CCFMatcher(ccfData);

test('P0-2: Adversarial suffix/parenthetical counterexamples NEVER confirm (0/385 across all CCF conferences)', () => {
  const mustNotConfirm = [
    'IEEE INFOCOM - A Technical Report',
    'IEEE INFOCOM 2025. Book of Abstracts',
    'ACM INFOCOM 2000. Conference on Industrial Applications',
    'Proceedings IEEE INFOCOM 2000. Conference on Industrial Applications',
    'IEEE INFOCOM. Short Track',
    'IEEE INFOCOM. Colocated Conferences',
    'IEEE INFOCOM (WKSP)',
    'IEEE INFOCOM (WIP)',
    'IEEE INFOCOM (Short-Paper)',
    'IEEE Transactions on Mobile Computing (Book Chapter)',
  ];
  for (const venue of mustNotConfirm) {
    const res = matcher.matchVenue({ venue });
    assert.notEqual(res.status, 'confirmed', `False confirmed on "${venue}": ${JSON.stringify(res)}`);
    assert.equal(res.rank, null);
  }

  // Must NOT even associate unrelated foreign workshop with INFOCOM
  const foreignWk = matcher.matchVenue({ venue: 'Workshop on applied analytics (INFOCOM)' });
  assert.equal(foreignWk.status, 'unknown', `Foreign workshop falsely linked: ${JSON.stringify(foreignWk)}`);

  // Full 385-conference stress sweep against Astra's 3 templates -> ZERO false confirmations!
  const templates = [
    (abbr) => `IEEE ${abbr} - A Technical Report`,
    (abbr) => `Proceedings IEEE ${abbr} 2000. Conference on Industrial Applications`,
    (abbr) => `IEEE ${abbr} (Short)`,
  ];
  let falseConfirmed = 0;
  const offenders = [];
  for (const v of ccfData.venues) {
    if (v.type !== 'conference' || !v.abbr) continue;
    for (const tmpl of templates) {
      const input = tmpl(v.abbr);
      const res = matcher.matchVenue({ venue: input });
      if (res.status === 'confirmed') {
        falseConfirmed++;
        if (offenders.length < 10) offenders.push({ input, res: res.venue?.abbr, source: res.matchSource });
      }
    }
  }
  assert.equal(falseConfirmed, 0, `Adversarial sweep had ${falseConfirmed} false confirmations: ${JSON.stringify(offenders)}`);

  // Real IEEE INFOCOM 2000 CrossRef title MUST still confirm CCF-A!
  const realInfocom = matcher.matchVenue({
    venue:
      'Proceedings IEEE INFOCOM 2000. Conference on Computer Communications. Nineteenth Annual Joint Conference of the IEEE Computer and Communications Societies (Cat. No.00CH37064)',
    expectedType: 'conference',
    truncated: false,
  });
  assert.equal(realInfocom.status, 'confirmed');
  assert.equal(realInfocom.rank, 'A');
});

test('P1-6: Shared DBLP series (Bioinformatics/ISMB, USS/HotSec), INFOCOM/ComCom, IWQoS, and PVLDB', () => {
  // Bioinformatics (ISMB) MUST resolve to ISMB (B), NOT Bioinformatics (A)
  const bioIsmb = matcher.matchVenue({
    dblpKey: 'journals/bioinformatics/Test24',
    booktitle: 'Bioinformatics (ISMB)',
  });
  assert.equal(bioIsmb.status, 'confirmed');
  assert.equal(bioIsmb.venue.abbr, 'ISMB');
  assert.equal(bioIsmb.rank, 'B');

  // Shared series + generic 2-word "Intelligent Systems" MUST NOT confirm ISMB (B)
  const bioGeneric = matcher.matchVenue({
    dblpKey: 'journals/bioinformatics/Test24',
    booktitle: 'Intelligent Systems',
  });
  assert.notEqual(bioGeneric.status, 'confirmed');
  assert.equal(bioGeneric.rank, null);

  // conf/uss + USENIX Security (Short) -> non-main-track, NOT A
  const ussShort = matcher.matchVenue({
    dblpKey: 'conf/uss/Short24',
    booktitle: 'USENIX Security (Short)',
    expectedType: 'conference',
  });
  assert.notEqual(ussShort.status, 'confirmed');
  assert.equal(ussShort.rank, null);

  // conf/infocom + Elsevier journal name "Computer Communications" -> NOT confirmed A
  const infocomComcom = matcher.matchVenue({
    dblpKey: 'conf/infocom/Bad24',
    booktitle: 'Computer Communications',
    expectedType: 'conference',
  });
  assert.notEqual(infocomComcom.status, 'confirmed');
  assert.equal(infocomComcom.rank, null);

  // IWQoS official historical Workshop full name -> confirmed CCF-B (was 682-venue recall miss!)
  const iwqosWk = matcher.matchVenue({
    venue: 'IEEE/ACM International Workshop on Quality of Service',
    expectedType: 'conference',
  });
  assert.equal(iwqosWk.status, 'confirmed');
  assert.equal(iwqosWk.rank, 'B');
  assert.equal(iwqosWk.venue.abbr, 'IWQoS');

  // PVLDB as journal carrier -> confirmed CCF-A (VLDB)
  const pvldb = matcher.matchVenue({
    dblpKey: 'journals/pvldb/Paper24',
    booktitle: 'Proc. VLDB Endow.',
    expectedType: 'journal',
  });
  assert.equal(pvldb.status, 'confirmed');
  assert.equal(pvldb.rank, 'A');
  assert.equal(pvldb.venue.abbr, 'VLDB');
});

test('P0-7: DBLP bare series sets trackVerified=false with honest note; section-checked Short Papers downgrades', () => {
  const bareSigir = matcher.matchVenue({
    dblpKey: 'conf/sigir/BonzaniniMR13',
    booktitle: 'SIGIR',
    expectedType: 'conference',
    dblpTrackChecked: false,
  });
  assert.equal(bareSigir.status, 'confirmed');
  assert.equal(bareSigir.rank, 'A');
  assert.equal(bareSigir.trackVerified, false);
  assert.match(bareSigir.reason, /长文\/短文/);

  const tocShort = matcher.matchVenue({
    dblpKey: 'conf/sigir/BonzaniniMR13',
    booktitle: 'SIGIR',
    expectedType: 'conference',
    pubType: 'Short Papers',
    dblpTrackChecked: true,
  });
  assert.notEqual(tocShort.status, 'confirmed');
  assert.equal(tocShort.rank, null);
  assert.equal(tocShort.nonMainTrack, true);
});

test('P1-7: arXiv parser rejects negated, conditional, withdrawn, and retracted acceptance claims', () => {
  const negativeComments = [
    'Not yet accepted at IEEE INFOCOM',
    'Never accepted at IEEE INFOCOM',
    'Not published in IEEE INFOCOM',
    'Under review. If accepted at IEEE INFOCOM, code will be released.',
    'Accepted to IEEE INFOCOM; later withdrawn',
    'Accepted at IEEE INFOCOM. This paper was retracted.',
  ];
  for (const comments of negativeComments) {
    const res = resolveArxivOffline({ comments }, matcher);
    assert.equal(
      res.match.status,
      'unknown',
      `arXiv negative comment falsely claimed acceptance ("${comments}"): ${JSON.stringify(res.match)}`
    );
  }
});
