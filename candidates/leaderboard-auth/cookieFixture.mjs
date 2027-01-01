import assert from 'node:assert/strict';

export const origin = 'https://game.invalid';
const callbackURL = origin + '/?account=verify';
export const headers = { Origin: origin, 'Content-Type': 'application/json' };

export async function login(f, email) {
  const response = await f.mf.dispatchFetch(origin + '/api/auth/sign-in/magic-link', {
    method: 'POST', headers, body: JSON.stringify({ email, callbackURL }),
  });
  assert.equal(response.status, 200);
  const mail = f.mailbox.shift();
  assert.equal(mail.email, email);
  const link = await f.mf.dispatchFetch(mail.url, { redirect: 'manual' });
  assert.equal(link.headers.get('Location'), callbackURL);
  const cookie = link.headers.get('Set-Cookie').split(';')[0];
  const session = await (await f.mf.dispatchFetch(origin + '/api/auth/get-session', { headers: { cookie } })).json();
  assert.equal(session.user.emailVerified, true);
  return { cookie, 'X-Expected-Auth-User': session.user.id };
}

export function request(f, auth, path, method, body) {
  return f.mf.dispatchFetch(origin + '/leaderboard/account/' + path, {
    method, headers: { ...headers, ...auth }, body,
  });
}

export async function account(f, auth, path, method, status, body) {
  const response = await request(f, auth, path, method, body);
  assert.equal(response.status, status, method + ' ' + path);
  if (status !== 204) return response.json();
}
