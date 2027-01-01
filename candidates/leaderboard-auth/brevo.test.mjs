import assert from 'node:assert/strict';
import test from 'node:test';
import { deliver, mailReady } from './brevo.mjs';

const env = { APP_ORIGIN: 'https://stage.invalid', BREVO_API_KEY: 'fixture',
  BREVO_SENDER_EMAIL: 'game@example.invalid', BREVO_SENDER_NAME: 'Game', BREVO_MODE: 'live' };
const email = 'player@example.invalid';
const code = 'A'.repeat(32);

test('mail configuration fails closed and only explicit live mode omits sandbox drop', async () => {
  for (const field of ['BREVO_MODE', 'BREVO_API_KEY', 'BREVO_SENDER_EMAIL', 'BREVO_SENDER_NAME']) {
    const missing = { ...env, [field]: undefined };
    assert.equal(mailReady(missing), false);
    await assert.rejects(deliver(missing, email, code, assert.fail), /Mail unavailable/);
  }
  assert.equal(mailReady({ ...env, BREVO_MODE: 'enabled' }), false);
  let calls = 0;
  await deliver(env, email, code, async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(init.redirect, 'manual');
    assert.equal(JSON.parse(init.body).headers, undefined);
    assert.equal(init.headers['api-key'], 'fixture');
    return Response.json({ messageId: 'accepted' }, { status: 201 });
  });
  assert.equal(calls, 1);
});

for (const [name, response] of [
  ['redirect', () => Response.redirect('https://other.invalid')],
  ['error', () => new Response(email, { status: 500 })],
  ['rate limit', () => new Response(code, { status: 429, headers: { 'Retry-After': '1' } })],
  ['timeout', () => { throw new DOMException(email, 'TimeoutError'); }],
  ['lost response', () => { throw Error(code); }],
  ['missing acknowledgement', () => Response.json({}, { status: 201 })],
  ['truncated acknowledgement', () => new Response('{', { status: 201 })],
]) test('single redacted failure on ' + name, async () => {
  let calls = 0, signal;
  await assert.rejects(deliver(env, email, code, async (_, init) => {
    calls++;
    signal = init.signal;
    return response();
  }), { message: 'Mail unavailable' });
  assert.ok(signal instanceof AbortSignal);
  assert.equal(calls, 1);
});
