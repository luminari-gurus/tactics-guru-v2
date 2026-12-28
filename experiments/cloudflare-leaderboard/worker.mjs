import { DurableObject } from 'cloudflare:workers';
import { boards, completion, fixtures, readBoard, schema, standings } from './model.mjs';

export class Board extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec(schema);
  }

  rows() {
    return this.ctx.storage.sql.exec(...standings(this.ctx.id.name)).toArray();
  }

  finish(index) {
    const storage = this.ctx.storage;
    const [insert, receipt] = completion(this.ctx.id.name, fixtures[index]);
    return storage.transactionSync(() => {
      storage.sql.exec(...insert);
      return storage.sql.exec(...receipt).one();
    });
  }
}

function relational(db, board) {
  const prepare = ([sql, ...args]) => db.prepare(sql).bind(...args);
  return {
    async rows() {
      return (await prepare(standings(board)).all()).results;
    },
    async finish(index) {
      const [, receipt] = await db.batch(completion(board, fixtures[index]).map(prepare));
      return receipt.results[0];
    },
  };
}

// Fixed fixture indices only. Never accept a client-supplied result.
export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const post = request.method === 'POST';
    if (post && pathname === '/init') {
      await env.DB.prepare(schema).run();
      return Response.json({ ready: true });
    }
    const match = /^\/(do|d1)(?:\/([a-z]+)(?:\/(\d+))?)?$/.exec(pathname);
    const [, engine, board = boards[0], index] = match ?? [];
    const missing = () => new Response(null, { status: 404 });
    if (!match || (post ? !fixtures[Number(index)] : request.method !== 'GET' || index !== undefined)) {
      return missing();
    }
    if (!boards.includes(board)) return post ? missing() : Response.json(await readBoard(board, []));
    const store = engine === 'do' ? env.BOARDS.getByName(board) : relational(env.DB, board);
    if (post) {
      const { runId } = await store.finish(Number(index));
      return Response.json({ runId, status: 'verified' });
    }
    return Response.json(await readBoard(board, await store.rows()));
  },
};
