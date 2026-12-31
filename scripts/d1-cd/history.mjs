import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const dryRunEvents = ['push', 'schedule', 'workflow_run'];

// This bounded lookup is only an optimization for a read-only dry build.
export function baseline({ total_count: total, workflow_runs: runs }) {
  assert(Array.isArray(runs) && Number.isSafeInteger(total) && total >= runs.length);
  const match = runs.find(run => dryRunEvents.includes(run.event) &&
    run.head_repository?.full_name === 'luminari-gurus/tactics-guru-v2');
  if (match) {
    assert.match(match.head_sha, /^[0-9a-f]{40}$/);
    return match.head_sha;
  }
  return total > runs.length || runs.length >= 100 ? 'incomplete' : 'bootstrap';
}

if (import.meta.main) console.log(baseline(JSON.parse(readFileSync(0, 'utf8'))));
