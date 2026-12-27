import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverSelection } from '../../scripts/verification-selection.mjs';

const config = ['-c', 'playwright.ranked-finish-witness.config.ts'];
const isHaste = row => row.file.endsWith('haste-wait.spec.ts');
const witness = row => row.project === 'desktop' || row.project === 'portrait-webkit';
const sorted = rows => rows.map(row => JSON.stringify(row)).sort();

test('Haste defaults retain desktop keyboard and portrait WebKit touch while full diagnostic restores every profile', () => {
  const full = discoverSelection(config, { PLAYWRIGHT_HASTE_FULL_MATRIX: '1' });
  const reduced = discoverSelection(config, { PLAYWRIGHT_HASTE_FULL_MATRIX: '0' });
  const haste = full.tests.filter(isHaste);
  assert.equal(haste.length, 12);
  assert.deepEqual([...new Set(haste.map(row => row.project))].sort(),
    ['desktop', 'desktop-webkit', 'landscape-webkit', 'mobile-landscape', 'mobile-portrait', 'portrait-webkit']);
  assert.deepEqual([...new Set(haste.map(row => row.title))].sort(), [
    'Wait ends the turn at once after the Haste strike is used',
    'Wait warns a boxed-in hero before giving up a ready Haste strike',
  ]);
  assert.equal(reduced.tests.filter(isHaste).length, 4);
  assert.deepEqual(sorted(reduced.tests), sorted(full.tests.filter(row => !isHaste(row) || witness(row))));
  assert.deepEqual(reduced.projects.map(({ testIgnore, ...project }) => project),
    full.projects.map(({ testIgnore, ...project }) => project));
});
