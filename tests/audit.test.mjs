import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { CCFMatcher } from '../src/core/matcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function walkJs(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkJs(full));
    else if (ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

test('Manifest P0-5 redlines: strict minimal permissions and valid match patterns', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf-8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['storage']);
  assert.deepEqual(manifest.host_permissions, ['https://api.crossref.org/*']);
  assert.deepEqual(manifest.optional_host_permissions, []);

  const matches = manifest.content_scripts.flatMap((cs) => cs.matches || []);
  assert.ok(matches.length >= 15);
  for (const pat of matches) {
    assert.notEqual(pat, '<all_urls>');
    assert.ok(!/https?:\/\/\*\/\*/.test(pat), `Wildcard host forbidden: ${pat}`);
    assert.ok(!/scholar\.google\.\*/.test(pat), `Illegal TLD wildcard forbidden: ${pat}`);
    assert.ok(/^https:\/\/[a-z0-9.-]+\//.test(pat), `Invalid match pattern: ${pat}`);
  }

  // Verify every declared file exists on disk
  const declaredFiles = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_page,
    ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]),
  ];
  for (const rel of declaredFiles) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing declared file: ${rel}`);
  }
});

test('Security & MV3 CSP redlines: zero innerHTML, zero eval, zero inline scripts, zero hardcoded external fetch', () => {
  const jsFiles = walkJs(path.join(ROOT, 'src'));
  assert.ok(jsFiles.length >= 14);
  for (const file of jsFiles) {
    const src = fs.readFileSync(file, 'utf-8');
    const rel = path.relative(ROOT, file);
    assert.ok(!/\.innerHTML\s*=/.test(src), `innerHTML assignment forbidden in ${rel}`);
    assert.ok(!/\.outerHTML\s*=/.test(src), `outerHTML assignment forbidden in ${rel}`);
    assert.ok(!/\beval\s*\(/.test(src), `eval forbidden in ${rel}`);
    assert.ok(!/\bnew\s+Function\s*\(/.test(src), `new Function forbidden in ${rel}`);
    assert.ok(!/translate\.googleapis\.com/i.test(src), `Unofficial GTX forbidden in v1.0 (${rel})`);
    assert.ok(!/wrdvpnisthebest/i.test(src), `Hardcoded WebVPN key forbidden in v1.0 (${rel})`);
  }

  for (const htmlRel of ['src/popup.html', 'src/options.html']) {
    const html = fs.readFileSync(path.join(ROOT, htmlRel), 'utf-8');
    const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gi)];
    assert.equal(inlineScripts.length, 0, `Inline <script> forbidden in ${htmlRel}`);
  }
});

test('CCF 2026 dataset SHA-256 checksum integrity and full round-trip precision >= 99.5%', () => {
  const dataset = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/ccf-2026.json'), 'utf-8'));
  const rawBytes = Buffer.from(JSON.stringify(dataset.venues), 'utf-8');
  const actualHash = 'sha256:' + crypto.createHash('sha256').update(rawBytes).digest('hex');
  assert.equal(dataset.meta.checksum, actualHash, 'Dataset SHA-256 checksum mismatch');

  const matcher = new CCFMatcher(dataset);
  let confirmedCorrect = 0;
  let confirmedWrong = 0;
  let nonConfirmed = 0;

  for (const v of dataset.venues) {
    const res = matcher.matchVenue({ venue: v.fullName, expectedType: v.type });
    if (res.status === 'confirmed') {
      if (res.rank === v.rank) confirmedCorrect++;
      else confirmedWrong++;
    } else {
      nonConfirmed++;
    }
  }

  const totalConfirmed = confirmedCorrect + confirmedWrong;
  const precision = totalConfirmed > 0 ? confirmedCorrect / totalConfirmed : 0;
  assert.equal(confirmedWrong, 0, `Found ${confirmedWrong} misclassified confirmed venues`);
  assert.ok(precision >= 0.995, `Confirmed precision ${precision} < 0.995`);
  assert.ok(
    confirmedCorrect / dataset.venues.length >= 0.98,
    `Expected >=98% round-trip coverage, got ${confirmedCorrect}/${dataset.venues.length} (nonConfirmed=${nonConfirmed})`
  );
});

test('SortDrawer single-dimension stable sorting puts unknown years/citations last', () => {
  const ctx = {
    globalThis: {},
    document: { addEventListener() {}, removeEventListener() {} },
  };
  ctx.globalThis = ctx;
  const code = fs.readFileSync(path.join(ROOT, 'src/ui/sort-drawer.js'), 'utf-8');
  vm.runInNewContext(code, ctx);

  const { stableSortRecords } = ctx.__SCHOLAR_TRIAGE__.SortDrawer;
  const sample = [
    { orderIndex: 0, year: null, citations: 50, match: { status: 'unknown', rank: null } },
    { orderIndex: 1, year: 2024, citations: null, match: { status: 'probable', rank: null, nonMainTrack: false } },
    { orderIndex: 2, year: 2025, citations: 120, match: { status: 'confirmed', rank: 'B' } },
    { orderIndex: 3, year: 2023, citations: 200, match: { status: 'confirmed', rank: 'A' } },
    { orderIndex: 4, year: 2025, citations: 10, match: { status: 'confirmed', rank: 'A' } },
  ];

  // CCF rank stable sort: confirmed A (#3, #4 preserving original order), B (#2), probable (#1), unknown (#0)
  const byCcf = Array.from(stableSortRecords(sample, 'ccf'), (r) => r.orderIndex);
  assert.deepEqual(byCcf, [3, 4, 2, 1, 0]);

  // Year sort: 2025 (#2, #4 stable), 2024 (#1), 2023 (#3), unknown year last (#0)
  const byYear = Array.from(stableSortRecords(sample, 'year'), (r) => r.orderIndex);
  assert.deepEqual(byYear, [2, 4, 1, 3, 0]);

  // Citations sort: 200 (#3), 120 (#2), 50 (#0), 10 (#4), unknown citations last (#1)
  const byCites = Array.from(stableSortRecords(sample, 'citations'), (r) => r.orderIndex);
  assert.deepEqual(byCites, [3, 2, 0, 4, 1]);
});
