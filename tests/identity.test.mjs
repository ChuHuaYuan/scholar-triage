import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildIdentityKeys,
  createEmptyReadingStore,
  findReadingRecord,
  normalizeArxivId,
  normalizeDoi,
  upsertReadingState,
} from '../src/core/identity.js';

test('DOI and arXiv ID normalization strips versions and URL wrappers', () => {
  assert.equal(normalizeDoi('https://doi.org/10.1109/TNET.2024.1234567.'), '10.1109/tnet.2024.1234567');
  assert.equal(normalizeArxivId('https://arxiv.org/abs/2405.12345v3'), '2405.12345');
  assert.equal(normalizeArxivId('arXiv:cs/0601001v2'), 'cs/0601001');
});

test('Cross-site identity reconciliation unifies Scholar (title) + IEEE (DOI) + arXiv (ID)', () => {
  const store = createEmptyReadingStore();

  // 1. User clicks title on Google Scholar (only title known)
  upsertReadingState(
    store,
    {
      title: 'StarMesh: Routing in Low Earth Orbit Satellite Networks',
      url: 'https://scholar.google.com/...',
    },
    { visited: true },
    1000
  );

  // 2. User opens same paper on IEEE Xplore (title + DOI) and marks manual Read
  upsertReadingState(
    store,
    {
      title: 'StarMesh: Routing in Low Earth Orbit Satellite Networks',
      doi: '10.1109/TNET.2025.999999',
      url: 'https://ieeexplore.ieee.org/document/999999',
    },
    { visited: true, read: true },
    2000
  );

  // 3. Later user sees arXiv version (only arXiv ID + title) -> finds unified record!
  const foundByDoi = findReadingRecord(store, { doi: '10.1109/TNET.2025.999999' });
  const foundByTitle = findReadingRecord(store, {
    title: 'StarMesh: Routing in Low Earth Orbit Satellite Networks',
  });
  assert.ok(foundByDoi);
  assert.equal(foundByDoi.id, foundByTitle.id);
  assert.equal(foundByDoi.visited, true);
  assert.equal(foundByDoi.read, true);
  assert.equal(foundByDoi.firstVisitedAt, 1000);
  assert.equal(foundByDoi.lastVisitedAt, 2000);
  assert.equal(Object.keys(store.records).length, 1);

  // 4. Separate arXiv record later bridged by title merges cleanly without losing visited/read
  upsertReadingState(store, { arxivId: '2501.00001' }, { visited: true }, 1500);
  assert.equal(Object.keys(store.records).length, 2);
  upsertReadingState(
    store,
    {
      arxivId: '2501.00001v2',
      title: 'StarMesh: Routing in Low Earth Orbit Satellite Networks',
    },
    {},
    3000
  );
  assert.equal(Object.keys(store.records).length, 1, 'Secondary record should merge into primary');
  const bridged = findReadingRecord(store, { arxivId: '2501.00001' });
  assert.equal(bridged.read, true);
  assert.equal(bridged.visited, true);
  assert.ok(buildIdentityKeys({ doi: '10.1109/TNET.2025.999999' }).includes('doi:10.1109/tnet.2025.999999'));
});
