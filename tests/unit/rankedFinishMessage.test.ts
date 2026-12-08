import { expect, test } from 'vitest';
import { rankedFinishMessage } from '../../src/persistence/rankedFinishOutbox';

test('describes the upload and verification stages without prompting a signed-in owner to sign in', () => {
  expect(rankedFinishMessage({ at: 1, status: 'pending', replay: '{}' })).toBe('Ranked finish pending upload.');
  expect(rankedFinishMessage({ at: 1, status: 'pending' })).toBe('Ranked finish pending verification.');
  expect(rankedFinishMessage({ at: 1, status: 'verified' })).toBe('Ranked finish verified.');
});
