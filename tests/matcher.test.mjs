import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { extractCodeUrls, resolveArxivOffline } from '../src/core/arxiv-parser.js';
import { CCFMatcher } from '../src/core/matcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const datasetPath = path.resolve(__dirname, '../data/ccf-2026.json');
const dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf-8'));

const t0 = performance.now();
const matcher = new CCFMatcher(dataset);
const initMs = performance.now() - t0;

test('dataset provenance metadata and fast cold initialization (<50ms)', () => {
  assert.equal(dataset.meta.edition, '2026');
  assert.ok(dataset.meta.checksum.startsWith('sha256:'));
  assert.ok(dataset.venues.length >= 650, `expected >=650 venues, got ${dataset.venues.length}`);
  assert.ok(initMs < 50, `matcher cold init took ${initMs.toFixed(1)}ms (>50ms)`);
});

test('P0-1: DBLP key false-positive redlines (SIGCOMM Poster & INFOCOM Workshop)', () => {
  const sigcommPoster = matcher.matchVenue({
    dblpKey: 'conf/sigcomm/ZhongLLDZC24',
    booktitle: 'SIGCOMM Posters and Demos 2024',
  });
  assert.notEqual(sigcommPoster.status, 'confirmed', 'SIGCOMM Poster must NOT be confirmed CCF-A');
  assert.equal(sigcommPoster.rank, null, 'SIGCOMM Poster must NOT have deterministic rank');
  assert.equal(sigcommPoster.nonMainTrack, true);

  const infocomWorkshop = matcher.matchVenue({
    dblpKey: 'conf/infocom/TanLLWWL25',
    booktitle: 'IEEE INFOCOM 2025 - IEEE Conference on Computer Communications Workshops (INFOCOM WKSHPS)',
  });
  assert.notEqual(infocomWorkshop.status, 'confirmed', 'INFOCOM Workshop must NOT be confirmed CCF-A');
  assert.equal(infocomWorkshop.rank, null);
  assert.equal(infocomWorkshop.nonMainTrack, true);

  // DBLP key with missing booktitle MUST NOT be confirmed CCF-A
  const bareDblpKey = matcher.matchVenue({
    dblpKey: 'conf/sigcomm/SomePaper24',
    booktitle: '',
  });
  assert.equal(bareDblpKey.status, 'probable');
  assert.equal(bareDblpKey.rank, null);

  // Real SIGCOMM & INFOCOM main track MUST be confirmed CCF-A
  const sigcommMain = matcher.matchVenue({
    dblpKey: 'conf/sigcomm/MainPaper24',
    booktitle: 'SIGCOMM',
  });
  assert.equal(sigcommMain.status, 'confirmed');
  assert.equal(sigcommMain.rank, 'A');

  const infocomMain = matcher.matchVenue({
    dblpKey: 'conf/infocom/MainPaper25',
    booktitle: 'INFOCOM',
  });
  assert.equal(infocomMain.status, 'confirmed');
  assert.equal(infocomMain.rank, 'A');
});

test('P0-1: CCF independent workshops (HotNets, HotOS, APNet, IWQoS) are NOT blocked', () => {
  const hotnets = matcher.matchVenue({
    dblpKey: 'conf/hotnets/Paper24',
    booktitle: 'Proceedings of the 23rd ACM Workshop on Hot Topics in Networks (HotNets)',
  });
  assert.equal(hotnets.status, 'confirmed');
  assert.equal(hotnets.rank, 'C');

  const apnet = matcher.matchVenue({
    dblpKey: 'conf/apnet/Paper25',
    booktitle: 'Asia-Pacific Workshop on Networking (APNet)',
  });
  assert.equal(apnet.status, 'confirmed');
  assert.equal(apnet.rank, 'C');

  const hotos = matcher.matchVenue({
    venue: 'USENIX Workshop on Hot Topics in Operating Systems (HotOS)',
  });
  assert.equal(hotos.status, 'confirmed');
  assert.equal(hotos.rank, 'B');

  // Even for an independent workshop, a Poster inside it is still non-main-track!
  const hotnetsPoster = matcher.matchVenue({
    dblpKey: 'conf/hotnets/Poster24',
    booktitle: 'HotNets 2024 Posters',
  });
  assert.equal(hotnetsPoster.nonMainTrack, true);
  assert.equal(hotnetsPoster.rank, null);
});

test('P1-8: multi-venue abbreviation collisions return ambiguous unless disambiguated', () => {
  // Bare FSE: SE (A) vs Fast Software Encryption (B)
  const bareFse = matcher.matchVenue({ venue: 'FSE 2024' });
  assert.equal(bareFse.status, 'ambiguous');
  assert.equal(bareFse.rank, null);
  assert.ok(bareFse.candidates.length >= 2);

  // Bare ASE without type signal: Conference (A) vs Journal (B)
  const bareAse = matcher.matchVenue({ venue: 'ASE 2024' });
  assert.equal(bareAse.status, 'ambiguous');
  assert.equal(bareAse.rank, null);

  // ASE disambiguated by journal full name -> B
  const aseJournal = matcher.matchVenue({ venue: 'Automated Software Engineering' });
  assert.equal(aseJournal.status, 'confirmed');
  assert.equal(aseJournal.rank, 'B');

  // ASE disambiguated by conference context -> A
  const aseConf = matcher.matchVenue({
    venue: 'International Conference on Automated Software Engineering (ASE)',
  });
  assert.equal(aseConf.status, 'confirmed');
  assert.equal(aseConf.rank, 'A');

  // Shared DBLP series key journals/bioinformatics -> Bioinformatics (A) vs ISMB (B)
  const sharedBio = matcher.matchVenue({
    dblpKey: 'journals/bioinformatics/Smith24',
    booktitle: '',
  });
  assert.equal(sharedBio.status, 'ambiguous');
  assert.equal(sharedBio.rank, null);

  const bioJournal = matcher.matchVenue({
    dblpKey: 'journals/bioinformatics/Smith24',
    journal: 'Bioinformatics',
    expectedType: 'journal',
  });
  assert.equal(bioJournal.status, 'confirmed');
  assert.equal(bioJournal.rank, 'A');
});

test('CCF 2026 updates and classic CS/Networking venues match accurately', () => {
  const cases = [
    { input: { venue: 'IEEE/ACM Transactions on Networking' }, rank: 'A' },
    { input: { venue: 'IEEE Transactions on Networking' }, rank: 'A' },
    { input: { venue: 'IEEE Journal on Selected Areas in Communications' }, rank: 'A' },
    { input: { venue: 'IEEE Transactions on Mobile Computing' }, rank: 'A' },
    { input: { venue: '2025 IEEE Conference on Computer Communications (INFOCOM)' }, rank: 'A' },
    { input: { venue: 'USENIX Symposium on Networked Systems Design and Implementation (NSDI)' }, rank: 'A' },
    { input: { venue: 'International Conference on Learning Representations (ICLR)' }, rank: 'A' }, // CCF 2026 A
    { input: { venue: 'Computational Visual Media', expectedType: 'journal' }, rank: 'B' }, // CVMJ upgraded to B in CCF 2026
    { input: { venue: 'Computational Visual Media', expectedType: 'conference' }, rank: 'C' }, // CVM Conference is C
    { input: { venue: 'Computer Networks' }, rank: 'B' },
    { input: { venue: 'IEEE Transactions on Network and Service Management' }, rank: 'C' },
  ];
  for (const c of cases) {
    const res = matcher.matchVenue(c.input);
    assert.equal(res.status, 'confirmed', `Expected confirmed for ${JSON.stringify(c.input)}, got ${JSON.stringify(res)}`);
    assert.equal(res.rank, c.rank, `Expected rank ${c.rank} for ${JSON.stringify(c.input)}, got ${res.rank}`);
  }
});

test('Google Scholar truncated venues are strictly capped at probable or unknown', () => {
  // Truncated proceedings could hide "Workshop" or "Posters" after "..."!
  const truncSigcomm = matcher.matchVenue({
    venue: 'Proceedings of the ACM SIGCOMM 2024…',
  });
  assert.equal(truncSigcomm.status, 'probable');
  assert.equal(truncSigcomm.rank, null);

  // Ambiguous short prefix like "IEEE Transactions on..." MUST stay unknown
  const truncGeneric = matcher.matchVenue({
    venue: 'IEEE Transactions on…',
  });
  assert.equal(truncGeneric.status, 'unknown');

  // Unique long truncated prefix -> probable (NOT confirmed)
  const truncTmc = matcher.matchVenue({
    venue: 'IEEE Transactions on Mobile Comp…',
  });
  assert.equal(truncTmc.status, 'probable');
  assert.equal(truncTmc.candidateRank, 'A');
  assert.equal(truncTmc.rank, null);
});

test('Non-CCF venues and short noisy tokens produce zero false positives', () => {
  for (const v of [
    'IEEE Access',
    'Sensors',
    'Applied Sciences',
    'arXiv preprint arXiv:2501.01234',
    'Journal of AI and ML Systems',
    'IEEE Open Journal of the Communications Society',
    'Findings of the Association for Computational Linguistics: ACL 2025',
  ]) {
    const res = matcher.matchVenue({ venue: v });
    assert.notEqual(res.status, 'confirmed', `False positive confirmed on "${v}": ${JSON.stringify(res)}`);
    assert.equal(res.rank, null);
  }
});

test('P1-11: arXiv parser distinguishes formal Journal-ref vs author self-claim in Comments', () => {
  const claimed = resolveArxivOffline(
    {
      title: 'Satellite Routing in LEO Mega-Constellations',
      comments: '14 pages, 8 figures. Accepted to ACM SIGCOMM 2025. Code: https://github.com/example/leo-route.',
      journalRef: '',
      abstract: 'We study LEO routing.',
    },
    matcher
  );
  assert.equal(claimed.match.status, 'probable', 'Author claim must be probable, not confirmed');
  assert.equal(claimed.match.rank, null);
  assert.equal(claimed.match.arxivSource, 'author_claim');
  assert.match(claimed.match.displayLabel, /作者声明录用/);
  assert.deepEqual(claimed.codeUrls, ['https://github.com/example/leo-route']);

  const published = resolveArxivOffline(
    {
      title: 'Congestion Control at Scale',
      comments: 'Camera ready',
      journalRef: 'IEEE/ACM Transactions on Networking, Vol. 32, No. 4, 2024',
      abstract: '',
    },
    matcher
  );
  assert.equal(published.match.status, 'confirmed');
  assert.equal(published.match.rank, 'A');
  assert.equal(published.match.arxivSource, 'journal_ref');

  assert.deepEqual(extractCodeUrls('See https://github.com/foo/bar.git) and https://github.com/topics/ai'), [
    'https://github.com/foo/bar',
  ]);
});

test('Batch performance: matching 50 mixed papers finishes well under 25ms', () => {
  const batch = Array.from({ length: 50 }, (_, i) => ({
    dblpKey: i % 3 === 0 ? 'conf/sigcomm/Test24' : '',
    booktitle: i % 3 === 0 ? (i % 6 === 0 ? 'SIGCOMM' : 'SIGCOMM Posters') : '',
    venue: i % 3 === 1 ? 'IEEE Transactions on Mobile Computing' : 'Proceedings of the IEEE INFOCOM 2025…',
  }));
  const start = performance.now();
  const out = batch.map((b) => matcher.matchVenue(b));
  const elapsed = performance.now() - start;
  assert.equal(out.length, 50);
  assert.ok(elapsed < 25, `50-paper batch took ${elapsed.toFixed(1)}ms (>25ms)`);
});
