// Internal only, after identity resolution. Mirrors the ordinary decisions in
// src/server/leaderboard/api.ts without handling sessions, HTTP or pilot metrics.
import { getAttempt, getAttemptByStartKey, startAttempt, validStartKey } from './issuance.mjs';
import { profileState } from './lifecycle.mjs';

export async function resolveStart(db, player, key, {
  admissions = 'closed', recover = false, clock = Date.now, generate, session,
} = {}) {
  const profile = await profileState(db, player);
  if (profile === 'deleted') return { error: 'accountDeleted' };
  if (profile === 'missing') return { error: 'notFound' };
  if (!validStartKey(key)) return { error: 'invalidStartKey' };

  let issued;
  if (recover) {
    issued = await getAttemptByStartKey(db, player, key);
    if (!issued) return { error: 'rankedStartNotFound' };
  } else {
    if (!profile.alias) return { error: 'aliasRequired' };
    const sevenOnly = admissions === 'seven';
    const admit = sevenOnly || admissions === 'open' || (admissions !== 'closed' && admissions.has(profile.id));
    // Even when enrollment is closed the store can return a retained start.
    issued = await startAttempt(db, player, key, { admit, sevenOnly, now: clock(), generate, session });
    if (!issued) return { error: admit ? 'noOpenRuleset' : 'admissionsClosed' };
  }
  if (issued.status === 'open' && clock() >= issued.ruleset.finishBy) return { error: 'attemptExpired' };
  return issued;
}

// Eligibility at first receipt only. Never enqueue a job or change the attempt.
export async function canFinish(db, player, runId, now = Date.now()) {
  const attempt = await getAttempt(db, player, runId);
  return attempt?.status === 'open' && attempt.createdAt <= now && now < attempt.ruleset.finishBy;
}
