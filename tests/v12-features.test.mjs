import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { CnJournalMatcher } from '../src/core/cn-matcher.js';
import { buildArxivBibtex, isValidBibtex } from '../src/core/crossref.js';
import { WarningMatcher } from '../src/core/warning-matcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const cnData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cn-journals.json'), 'utf-8'));
const warnData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/warning-journals.json'), 'utf-8'));

const cnMatcher = new CnJournalMatcher(cnData);
const warnMatcher = new WarningMatcher(warnData);

test('CnJournalMatcher matches CCF 2025 T1/T2/T3 and strictly separates bilingual ZTE editions', () => {
  const jsj = cnMatcher.match({ journal: '计算机学报', langHint: 'zh' });
  assert.ok(jsj);
  assert.equal(jsj.tier, 'T1');
  assert.equal(jsj.displayLabel, 'CCF高质量 T1');

  const tx = cnMatcher.match({ journal: '通信学报', langHint: 'zh' });
  assert.ok(tx);
  assert.equal(tx.tier, 'T1');

  // Astra P1-8 redline: 中兴通讯技术 Chinese edition = T3 vs English ZTE Communications = T2!
  const zteZh = cnMatcher.match({ journal: '中兴通讯技术', langHint: 'zh' });
  assert.ok(zteZh);
  assert.equal(zteZh.tier, 'T3');
  assert.equal(zteZh.lang, 'zh');

  const zteEn = cnMatcher.match({ journal: 'ZTE Communications', langHint: 'en' });
  assert.ok(zteEn);
  assert.equal(zteEn.tier, 'T2');
  assert.equal(zteEn.lang, 'en');

  // Truncated Chinese name returns null
  assert.equal(cnMatcher.match({ journal: '计算机...', truncated: true }), null);
});

test('WarningMatcher distinguishes CAS 2025 latest warnings vs 2024 historical warnings and skips conferences', () => {
  const w2025 = warnMatcher.match({ issns: ['0929-6212'] });
  assert.ok(w2025);
  assert.equal(w2025.year, 2025);
  assert.equal(w2025.isLatestYear, true);
  assert.equal(w2025.displayLabel, '⚠️ 预警(2025)');

  const w2024 = warnMatcher.match({ journal: 'Multimedia Tools and Applications' });
  assert.ok(w2024);
  assert.equal(w2024.year, 2024);
  assert.equal(w2024.isLatestYear, false);
  assert.equal(w2024.displayLabel, '⚠️ 曾预警(2024)');

  // Never flags conference papers
  assert.equal(
    warnMatcher.match({ journal: 'Wireless Personal Communications', expectedType: 'conference' }),
    null
  );
  // Never flags truncated text without ISSN
  assert.equal(
    warnMatcher.match({ journal: 'Wireless Personal ...', truncated: true }),
    null
  );
});

test('P1-12: BibTeX validator blocks HTML error pages and offline arXiv BibTeX generator works', () => {
  assert.equal(isValidBibtex('<!doctype html><html><body>502 Bad Gateway</body></html>'), false);
  assert.equal(isValidBibtex('Resource not found.'), false);
  assert.equal(isValidBibtex('@article{foo2025,\n  title={Test Paper},\n  year={2025}\n}'), true);

  const bib = buildArxivBibtex({
    arxivId: 'arXiv:2501.12345v2',
    title: 'LEO Satellite Routing {Survey}',
    year: 2025,
    url: 'https://arxiv.org/abs/2501.12345',
  });
  assert.ok(isValidBibtex(bib));
  assert.match(bib, /eprint=\{2501\.12345\}/);
});
