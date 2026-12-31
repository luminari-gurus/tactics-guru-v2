// Candidate-only verifier state. The gameplay world codec does not preserve
// queued enemy actions, undo or the verifier's input and receipt cursors.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { playerFeatPins as pins } from '../../src/domain/rankedDungeonProductionFeats.ts';
import { decodeProductionWorld, encodeProductionWorld } from '../../src/domain/rankedProductionSave.ts';
import { rankedDungeonCheckpointLimits } from '../../src/server/rankedDungeonVerification.ts';

export function continuationCodec(secret, attempt, receivedAt, replay) {
  if (!(secret instanceof Uint8Array) || secret.byteLength < 32) throw new RangeError('Invalid fixture key');
  const key = Buffer.from(secret);
  const identity = JSON.stringify([attempt, receivedAt, replay]);
  const sign = body => createHmac('sha256', key).update('candidate-seven-slice-v1\0')
    .update(identity).update('\0').update(body).digest('base64url');

  return {
    save({ dungeon, ...cursor }, party) {
      const world = encodeProductionWorld(dungeon, party, pins);
      if (!world) throw new Error('Cannot encode slice world');
      const body = Buffer.from(JSON.stringify({ version: 1, world, cursor })).toString('base64url');
      const token = body + '.' + sign(body);
      if (token.length > rankedDungeonCheckpointLimits.bytes) throw new RangeError('Slice checkpoint limit');
      return token;
    },
    open(token) {
      if (typeof token !== 'string' || token.length > rankedDungeonCheckpointLimits.bytes ||
          !/^[\w-]+\.[\w-]{43}$/.test(token)) return null;
      const body = token.slice(0, -44);
      if (!timingSafeEqual(Buffer.from(token.slice(-43)), Buffer.from(sign(body)))) return null;
      // Only authenticated output of this version of the local writer.
      const { version, world, cursor } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (version !== 1) return null;
      const saved = decodeProductionWorld(world, pins);
      if (!saved || saved.state.id !== attempt.runId || saved.state.seed !== attempt.seed ||
          (saved.boundary === 'active') !== !!cursor.battle) return null;
      return { party: saved.party, progress: { ...cursor, dungeon: saved.state } };
    },
  };
}
