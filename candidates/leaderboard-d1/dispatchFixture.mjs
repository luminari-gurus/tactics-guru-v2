import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions.ts';
import { startAttempt } from './issuance.mjs';

const { Miniflare } = createRequire(join(process.env.MF_ROOT, 'package.json'))('miniflare');
export const player = { trustedPlayerId: 'fixture' };

export async function fixture(t, pins = rankedDungeonV3, runtime = {}, finishBy = 6500) {
  const dir = await mkdtemp(join(tmpdir(), 'dispatch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let mf, db;
  async function restart() {
    await mf?.dispose();
    mf = new Miniflare({
      host: '127.0.0.1', port: 0, modules: true, script: 'export default {}', cf: false, ...runtime,
      compatibilityDate: '2026-07-01',
      outboundService: typeof runtime.outboundService === 'function' ? runtime.outboundService
        : () => new Response(null, { status: 403 }),
      d1Databases: { DB: 'fictional' }, d1Persist: dir,
    });
    db = await mf.getD1Database('DB');
  }
  await restart();
  t.after(() => mf.dispose());
  for (const name of ['0001-standings', '0002-personal', '0003-alias', '0004-attempts',
    '0005-issuance', '0006-finish', '0007-processing', '0008-sweep']) {
    const sql = await readFile(new URL('./' + name + '.sql', import.meta.url), 'utf8');
    await db.batch(sql.split(/;(?=\s*$)/m).filter(s => s.trim()).map(s => db.prepare(s)));
  }
  if (pins === null) return {
    worker: () => mf.getWorker(), get db() { return db; }, restart,
    origin: async () => (await mf.ready).origin, fetch: (url, init) => mf.dispatchFetch(url, init),
  };
  await db.prepare("INSERT INTO player_profiles (id, alias) VALUES ('fixture', 'Runner')").run();
  await db.prepare(`INSERT INTO rulesets (id, opens_at, closes_at, finish_by, encounter_policy,
    replay_version, rules_version, rng_version, content_version, scoring_version, material_loot, gathering)
    VALUES (?, 0, 6000, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(pins.id, finishBy, pins.encounterPolicy,
      pins.replayVersion, pins.rulesVersion, pins.rngVersion, pins.contentVersion, pins.scoringVersion,
      pins.materialLoot ?? null, pins.gathering ?? null).run();
  return { worker: () => mf.getWorker(), get db() { return db; }, restart,
    issue: (runId, seed = 1) => startAttempt(db, player, runId, {
      admit: true, now: 1000, generate: () => ({ runId, seed }),
    }),
    results: async () => (await db.prepare('SELECT * FROM ranked_results').all()).results,
  };
}
