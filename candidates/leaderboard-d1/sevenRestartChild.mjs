// Test subprocess. Only the signed token crosses the on-disk restart boundary.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { startSevenSlices } from './sevenSlices.mjs';

const { job, hex, file, stop, prior } = JSON.parse(readFileSync(0, 'utf8'));
const key = Buffer.from(hex, 'hex');
let checkpoint = prior ? readFileSync(file, 'utf8') : undefined;
let work = 0, peak = 0;
for (;;) {
  const advance = startSevenSlices({ ...job, checkpoint }, key);
  assert.ok(advance);
  const budget = stop === 'late' ? Math.min(24, 634 - prior - work)
    : stop === 'reload' || stop === 'move' || stop === 'undo' ? 1 : 24;
  const slice = advance(budget);
  assert.ok(slice.work > 0 && slice.work <= budget);
  work += slice.work;
  assert.ok(prior + work <= 732);
  if (slice.status === 'complete') {
    assert.equal(stop, 'finish');
    process.stdout.write(JSON.stringify({ work, peak, final: slice.checkpoint }));
    break;
  }
  assert.equal(slice.status, 'pending');
  checkpoint = slice.checkpoint;
  const bytes = Buffer.byteLength(checkpoint);
  peak = Math.max(peak, bytes);
  const { queued, reloads, hasPreviousMove } = slice.cursor;
  if ((stop === 'late' && prior + work === 634) || (stop === 'reload' && reloads) || (stop === 'enemy' && queued) ||
      (stop === 'move' && hasPreviousMove) || stop === 'undo') {
    writeFileSync(file, checkpoint);
    process.stdout.write(JSON.stringify({ work, peak, bytes, cursor: slice.cursor }));
    break;
  }
}
