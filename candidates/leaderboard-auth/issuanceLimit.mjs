// Expiring records in the pinned Better Auth verification store. This indexed
// namespace is disjoint from magic-link:<digest>. Never store an address or IP.
const namespace = 'tg-mail-attempt-v1';
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export async function reserveIssue(env, email, ip) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.AUTH_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const tag = async value => new Uint8Array(await crypto.subtle.sign('HMAC', key,
    encoder.encode(namespace + ':' + value))).toHex();
  const address = await tag('email:' + email.trim().toLowerCase());
  const source = ip ? await tag('ip:' + ip) : null;

  // A single conditional insert serializes competing isolates. Use database
  // time, even across restarts. Failures after reservation still consume it.
  const db = env.AUTH_DB;
  const [, result] = await db.batch([
    db.prepare(`DELETE FROM verification WHERE identifier = ? AND expiresAt <= ${now}`).bind(namespace),
    db.prepare(`INSERT INTO verification(id, identifier, value, expiresAt, createdAt, updatedAt)
      SELECT ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now','+60 seconds'), ${now}, ${now}
      FROM (SELECT count(*) AS total, count(*) FILTER (WHERE json_extract(value,'$.address') = ?) AS recipient,
        count(*) FILTER (WHERE json_extract(value,'$.source') = ?) AS client
        FROM verification WHERE identifier = ? AND expiresAt > ${now})
      WHERE total < 60 AND recipient < 5 AND client < 10`)
      .bind(crypto.randomUUID(), namespace, JSON.stringify({ address, source }), address, source, namespace),
  ]);
  return result.meta.changes === 1;
}
