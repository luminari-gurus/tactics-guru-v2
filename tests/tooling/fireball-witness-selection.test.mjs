import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverSelection } from '../../scripts/verification-selection.mjs';

const config = ['-c', 'playwright.ranked-finish-witness.config.ts'];
const rail = 'Fireball rail: the drawn area and named units match the cast, and cancelling spends nothing';
const radial = 'Fireball radial: aiming at a tile reviews the same area before it can be cast';
const isFireball = row => row.file.endsWith('fireball-targeting.spec.ts');
const sorted = rows => rows.map(row => JSON.stringify(row)).sort();
const desktops = ['desktop', 'desktop-webkit'];
const selected = row => desktops.includes(row.project)
  || row.title === rail && ['mobile-portrait', 'landscape-webkit'].includes(row.project)
  || row.title === radial && ['mobile-landscape', 'portrait-webkit'].includes(row.project);

test('Fireball keeps both skins on both desktop engines and crossed touch orientations, with the complete diagnostic unchanged', () => {
  const full = discoverSelection(config, { PLAYWRIGHT_FIREBALL_FULL_MATRIX: '1', PLAYWRIGHT_HASTE_FULL_MATRIX: '0' });
  const reduced = discoverSelection(config, { PLAYWRIGHT_FIREBALL_FULL_MATRIX: '0', PLAYWRIGHT_HASTE_FULL_MATRIX: '0' });
  const original = full.tests.filter(isFireball);
  assert.equal(original.length, 12);
  assert.deepEqual([...new Set(original.map(row => row.title))].sort(), [radial, rail].sort());
  assert.deepEqual([...new Set(original.map(row => row.project))].sort(),
    ['desktop', 'desktop-webkit', 'landscape-webkit', 'mobile-landscape', 'mobile-portrait', 'portrait-webkit']);
  assert.equal(reduced.tests.filter(isFireball).length, 8);
  assert.deepEqual(sorted(reduced.tests), sorted(full.tests.filter(row => !isFireball(row) || selected(row))));
  assert.deepEqual(reduced.projects.map(({ grepInvert, ...project }) => project),
    full.projects.map(({ grepInvert, ...project }) => project));
});
