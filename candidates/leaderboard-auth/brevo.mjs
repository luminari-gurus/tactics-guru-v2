export const confirmPath = '/api/auth/confirm';
const cookieName = '__Host-tg-confirm';
const cookieFlags = '; Path=/; Secure; HttpOnly; SameSite=Strict';
const noStore = { 'Cache-Control': 'no-store' };

export function mailReady(env) {
  return ['sandbox', 'live'].includes(env.BREVO_MODE) &&
    typeof env.BREVO_API_KEY === 'string' && /^[!-~]+$/.test(env.BREVO_API_KEY) &&
    typeof env.BREVO_SENDER_EMAIL === 'string' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(env.BREVO_SENDER_EMAIL) &&
    typeof env.BREVO_SENDER_NAME === 'string' && !!env.BREVO_SENDER_NAME.trim() && !/[\r\n]/.test(env.BREVO_SENDER_NAME);
}

// The only URL in the message is a static form. Never send the verification URL.
export async function deliver(env, email, token, send = fetch) {
  if (!mailReady(env) || !/^[A-Za-z]{32}$/.test(token)) throw Error('Mail unavailable');
  try {
    const response = await send('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000),
      headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: env.BREVO_SENDER_EMAIL, name: env.BREVO_SENDER_NAME }, to: [{ email }],
        ...(env.BREVO_MODE === 'sandbox' && { headers: { 'X-Sib-Sandbox': 'drop' } }),
        subject: 'Confirm your Tactics Guru sign-in',
        textContent: ['Open this page in the browser where you requested sign-in:',
          env.APP_ORIGIN + confirmPath, 'Paste this code within five minutes:', token,
          'Never share this code. If you did not request sign-in, ignore this email.'].join('\n'),
      }),
    });
    if (response.status === 201) {
      const receipt = await response.json();
      if (typeof receipt?.messageId === 'string' && receipt.messageId.trim()) return;
    } else await response.body?.cancel();
  } catch { /* A timeout or unreadable acknowledgement may follow acceptance. Never retry here. */ }
  throw Error('Mail unavailable');
}

// Bind Better Auth's native one-use token to the issuing browser without
// storing it in a cookie, a URL or another database. Only the newest request wins.
async function binding(env, token, proof) {
  const encode = value => new TextEncoder().encode(value);
  const key = await crypto.subtle.importKey('raw', encode(env.AUTH_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const input = encode('tg-confirm-v1:' + env.APP_ORIGIN + ':' + token);
  if (proof) return crypto.subtle.verify('HMAC', key, Uint8Array.fromHex(proof), input);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, input)).toHex();
}

export async function issued(env, token) {
  return Response.json({ status: true }, { headers: { ...noStore,
    'Set-Cookie': cookieName + '=' + await binding(env, token) + cookieFlags + '; Max-Age=300' } });
}

export async function confirm(request, env, auth) {
  if (request.method === 'GET') return new Response(`<!doctype html><html lang="en">
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Confirm sign-in · Tactics Guru</title><main><h1>Confirm Tactics Guru sign-in</h1>
    <p>Use the browser where you requested your newest code. It expires after five minutes.</p>
    <form method="post"><label>Email code <input name="code" required autocomplete="one-time-code"
    autocapitalize="none" spellcheck="false" pattern="[A-Za-z]{32}"></label>
    <button>Confirm sign-in</button></form></main></html>`, { headers: { ...noStore,
    'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" } });
  const refused = () => new Response('Use the latest code in the requesting browser or request a new one.',
    { status: 400, headers: noStore });
  const proof = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-tg-confirm=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!proof || request.method !== 'POST' || request.headers.get('Origin') !== env.APP_ORIGIN ||
      request.headers.get('Content-Type') !== 'application/x-www-form-urlencoded' ||
      !request.body) return refused();
  const reader = request.body.getReader();
  const bytes = new Uint8Array(37); // code= followed by the native 32-letter value
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > bytes.length) {
      await reader.cancel();
      return refused();
    }
    bytes.set(value, size);
    size += value.length;
  }
  const token = /^code=([A-Za-z]{32})$/.exec(new TextDecoder().decode(bytes))?.[1];
  if (!token || !await binding(env, token, proof)) return refused();
  // Call the native endpoint in-process. Never forward its JSON session token.
  const result = await auth.api.magicLinkVerify({ headers: request.headers, query: { token }, asResponse: true });
  if (!result.ok || !result.headers.has('Set-Cookie')) return refused();
  const headers = new Headers({ ...noStore, Location: env.APP_ORIGIN + '/?account=verify' });
  for (const cookie of result.headers.getSetCookie()) headers.append('Set-Cookie', cookie);
  headers.append('Set-Cookie', cookieName + '=' + cookieFlags + '; Max-Age=0');
  return new Response(null, { status: 303, headers });
}
