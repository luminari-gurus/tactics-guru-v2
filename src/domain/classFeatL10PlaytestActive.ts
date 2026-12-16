import { readReplay } from './battle';
import { issueL10PlaytestCatalogProof } from './classFeatL10PlaytestScope';
import { canonical, hashCanonical } from './contentIdentity';
import { DRAUGHT_REPLAY_FORMAT_VERSION, REPLAY_FORMAT_VERSION, RULE_BOUNDS } from './constants';
import { DUNGEON_SAVE_MAX_BYTES, utf8Bytes } from './dungeonSaveEnvelope';
import { replayCommandSequence } from './turns';
import type { BattleState, ReplayCommand } from './types';
import { hasShape, isDenseArray } from './validation';

// Staged active member of the tagged family. Format 2 (noncombat) is unchanged.
const KIND='tactics-guru:local-dungeon-class-feats';
const FORMAT=3;
const ENCOUNTER=['slot','mapId','seed'] as const;
const DESCRIPTOR=['runId','revision','cohort','rules','catalog','checkpoint','slot','mapId','seed'] as const;

interface ActiveProof {
  readonly origin:string;
  readonly encounter:{readonly slot:number;readonly mapId:string;readonly seed:number};
  readonly commands:readonly ReplayCommand[];
  readonly active:BattleState;
}
const withinLimit=(text:string)=>text.length<=DUNGEON_SAVE_MAX_BYTES && utf8Bytes(text)<=DUNGEON_SAVE_MAX_BYTES;
function serialize(payload:unknown):string {
  const body=canonical({kind:KIND,format:FORMAT,payload});
  return '{"digest":'+JSON.stringify(hashCanonical(body))+','+body.slice(1);
}

/** Proof only. The expected descriptor comes from outside the record. Its
 * checksum detects damage, not authorization, contact, or the latest write. */
export async function decodeClassFeatL10PlaytestActive(text:unknown,expected:unknown) {
  try {
    if (typeof text!=='string' || !withinLimit(text) || !hasShape(expected,DESCRIPTOR)) return null;
    const envelope:unknown=JSON.parse(text);
    if (!hasShape(envelope,['kind','format','payload','digest']) || envelope.kind!==KIND || envelope.format!==FORMAT ||
        !hasShape(envelope.payload,['origin','encounter','commands','active'])) return null;
    const {origin,encounter,commands,active}=envelope.payload;
    if (typeof origin!=='string' || !hasShape(encounter,ENCOUNTER) ||
        !isDenseArray(commands,RULE_BOUNDS.commandCount.max) ||
        encounter.slot!==expected.slot || encounter.mapId!==expected.mapId || encounter.seed!==expected.seed ||
        serialize(envelope.payload)!==text) return null;
    const {runId,revision,cohort,rules,catalog,checkpoint,slot,mapId,seed}=expected;
    const proof=await issueL10PlaytestCatalogProof({kind:'isolated-l10-battle-proof',text:origin,slot,
      descriptor:{runId,revision,cohort,rules,catalog,checkpoint,slot}});
    if (!proof || proof.initial.mapId!==mapId || proof.initial.seed!==seed) return null;

    // Never accept a serialized initial state. Only commands replayed against
    // the exact canonical projected HP, inventory, initiative and RNG may run.
    const {initial,catalog:issued}=proof;
    const read=readReplay({format:initial.draughts?DRAUGHT_REPLAY_FORMAT_VERSION:REPLAY_FORMAT_VERSION,
      versions:initial.versions,initial,commands},issued);
    if (!read.ok) return null;
    const replay=replayCommandSequence(initial,read.replay.commands,issued);
    if (!replay.ok || replay.state.outcome!=='ongoing' || canonical(replay.state)!==canonical(active)) return null;
    return {state:replay.state,catalog:issued,events:replay.events,commands:read.replay.commands} as const;
  } catch {return null;}
}

/** Staged bytes only: no writer, rewards, XP or application resume. */
export async function encodeClassFeatL10PlaytestActive(proof:ActiveProof,expected:unknown):Promise<string|null> {
  try {
    const text=serialize(proof);
    return await decodeClassFeatL10PlaytestActive(text,expected) ? text : null;
  } catch {return null;}
}
