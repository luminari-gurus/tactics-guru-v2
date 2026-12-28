import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { boards, completion, fixtures, readBoard, schema, standings } from './model.mjs';
import { reference } from './reference.mjs';

for (const layout of ['shared', 'per-board']) {
  test(layout + ' SQLite projection matches RankedStandings', async t => {
    const oracle = reference();
    t.after(oracle.close);
    const stores = new Map();
    function database(board) {
      const key = layout === 'shared' ? '*' : board;
      if (!stores.has(key)) {
        const db = new DatabaseSync(':memory:');
        t.after(() => db.close());
        db.exec(schema);
        stores.set(key, db);
      }
      return stores.get(key);
    }
    async function check() {
      for (const board of boards) {
        const [sql, ...args] = standings(board);
        const rows = database(board).prepare(sql).all(...args);
        assert.deepEqual(await readBoard(board, rows), oracle.read(board));
      }
    }
    await check();
    for (const board of boards) {
      const count = board === 'moon' ? fixtures.length : 1;
      const db = database(board);
      for (let i = 0; i < count; i++) {
        const row = fixtures[i];
        oracle.finish(board, i);
        const [[insert, ...values], [select, ...key]] = completion(board, row);
        for (const changes of [1, 0]) {
          assert.equal(db.prepare(insert).run(...values).changes, changes);
          assert.equal(db.prepare(select).get(...key).runId, row.id);
        }
        await check();
      }
    }
    const { rows } = oracle.read();
    assert.equal(rows.length, 20);
    assert.deepEqual(rows.slice(0, 5).map(r => [r.alias, r.rank]), [
      ['First', 1], ['Nova', 1], ['Comet', 1], ['Echo', 4], ['echo', 5],
    ]);
    assert.equal(rows.at(-1).alias, 'Star14');
  });
}
