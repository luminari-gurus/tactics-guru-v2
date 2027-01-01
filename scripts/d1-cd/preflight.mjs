// Offline consistency check only. No target lookup, credential inputs or deploy path.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { expectedGameMigrations } from './combined.mjs';
import { workflowIdentity } from './check.mjs';
import { entry, verifyPackage } from './package.mjs';

// Symbolic slots only. These are not Cloudflare names, IDs or Wrangler configuration.
function identity(environment) {
  assert(['staging', 'production'].includes(environment), 'Unknown environment');
  return {
    environment, account: environment + '/account', worker: environment + '/api',
    credentialSlot: environment + '/publisher',
    databases: { AUTH_DB: environment + '/auth', DB: environment + '/game' },
    queues: { FINISH_QUEUE: environment + '/finish' },
    services: {}, versionMetadata: 'VERSION_METADATA',
  };
}

// The expected source and both digests must come from an independent trusted
// record, never from the candidate files. This does not authenticate that record.
export async function preflight(expected, evidence) {
  const { environment, main, source, receiptSha256, packageSha256 } = expected;
  const target = identity(environment);
  assert.match(main, /^[a-f0-9]{40}$/);
  assert.equal(source.head, main, 'Superseded revision');
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), main, 'Wrong checkout');
  const { workflow, revision, run, attempt } = source.provenance ?? {};
  workflowIdentity({ GITHUB_WORKFLOW_REF: workflow, GITHUB_WORKFLOW_SHA: revision,
    GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt }, main);
  assert.equal(hash('sha256', evidence.receiptBytes), receiptSha256, 'Receipt digest mismatch');
  const receipt = JSON.parse(evidence.receiptBytes);
  assert.equal(receipt.multipart.sha256, packageSha256, 'Unexpected package');
  await verifyPackage(evidence.packageBytes, receipt, source);

  const runtime = source.runtime;
  assert.equal(runtime.entry, entry);
  for (const kind of ['databases', 'queues', 'services']) {
    assert.deepEqual(runtime[kind], Object.keys(target[kind]));
  }
  assert.equal(runtime.handlers, 'fetch queue scheduled health-v1');
  assert.equal(runtime.versionMetadata, target.versionMetadata);
  assert.equal(runtime.inventory, true);
  assert.deepEqual(runtime.secrets, ['AUTH_SECRET', 'CHECKPOINT_KEY', 'BREVO_API_KEY']);
  assert.deepEqual(runtime.flags, ['RELEASE_ENV', 'RELEASE_SHA', 'APP_ORIGIN', 'BREVO_SENDER_EMAIL', 'BREVO_SENDER_NAME', 'BREVO_MODE',
    'PUBLIC_READS', 'RANKED_ADMISSIONS']);
  assert.match(runtime.authSchema, /^[a-f0-9]{64}$/);
  assert.deepEqual(runtime.gameSchema.map(([path]) => path), expectedGameMigrations(true, true));
  for (const pair of runtime.gameSchema) {
    assert(Array.isArray(pair) && pair.length === 2, 'Expected a migration path and digest pair');
    assert.equal(pair[1], hash('sha256', execFileSync('git', ['show', main + ':' + pair[0]])), 'Migration digest mismatch');
  }

  // Require the already-applied state. Never infer a migration plan from a difference.
  assert(isDeepStrictEqual(evidence.inventory, {
    ...target, authSchema: runtime.authSchema, gameSchema: runtime.gameSchema, pending: [],
  }), 'Target bindings or schema mismatch');
  if (environment === 'production') {
    assert.deepEqual(expected.staging, {
      target: identity('staging'), main, receiptSha256, packageSha256,
      health: 'passed', rollbackDrill: 'passed',
    });
  }
  return { environment, main, packageSha256, delivery: 'disabled' };
}
