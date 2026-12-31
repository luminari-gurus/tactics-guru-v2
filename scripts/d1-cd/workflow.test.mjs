import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

const { steps } = parse(readFileSync('.github/workflows/d1-candidate.yml', 'utf8')).jobs.check;
const prior = steps.find(step => step.id === 'prior');
const history = steps.find(step => step.id === 'history');
const final = steps.at(-1);
const repo = 'luminari-gurus/tactics-guru-v2';
const head = 'a'.repeat(40), older = 'b'.repeat(40);

// Execute the workflow's actual filters and shell decisions, with no credentials or network.
const mock = `
gh() {
  [[ "$1" == api ]] || return 1
  case "$2" in
    "repos/$GITHUB_REPOSITORY/git/ref/heads/main") jq -r "$4" <<< "$REF" ;;
    "repos/$GITHUB_REPOSITORY/actions/workflows/d1-candidate.yml/runs?branch=main&status=success&per_page=$PAGE")
      jq -r "$4" <<< "$RUNS" ;;
    "repos/$GITHUB_REPOSITORY/git/trees/$OLDER?recursive=1") echo '{"tree":[]}' ;;
    *) return 1 ;;
  esac
}
`;

test('only an eligible exact revision skips checkout, with live main checked before and after', t => {
  const dir = mkdtempSync(join(tmpdir(), 'd1-events-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function execute(step, runs, live = head) {
    const output = join(dir, 'result');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-euo', 'pipefail', '-c', mock + step.run], {
      encoding: 'utf8', env: {
        PATH: process.env.PATH, GITHUB_REPOSITORY: repo, GITHUB_SHA: head, RUNNER_TEMP: dir,
        GITHUB_OUTPUT: output, GITHUB_ENV: output, OLDER: older,
        REF: JSON.stringify({ object: { sha: live } }), PAGE: step === prior ? '1' : '100',
        RUNS: JSON.stringify({ total_count: runs.length, workflow_runs: runs }),
      },
    });
    return { status: result.status, stderr: result.stderr, output: readFileSync(output, 'utf8') };
  }
  const row = { event: 'workflow_run', head_repository: { full_name: repo }, head_sha: head };
  for (const event of ['push', 'schedule', 'workflow_run']) {
    const result = execute(prior, [{ ...row, event }]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.output, /^duplicate=true$/m);
  }
  const previous = { ...row, head_sha: older };
  const fork = { ...row, head_repository: { full_name: 'fork/repo' } };
  for (const runs of [[], [previous], [fork], [{ ...row, event: 'pull_request' }]]) {
    const result = execute(prior, runs);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.output, /^duplicate=true$/m);
  }
  const result = execute(history, [fork, previous]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output.trim(), 'D1_BASE=' + older);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'previous.json'))), { tree: [] });
  assert.equal(execute(final, []).status, 0);
  for (const step of [prior, history, final]) assert.equal(execute(step, [row], older).status, 1);
});
