const reserved = new Set([
  'admin', 'administrator', 'anonymous', 'deletedplayer', 'guest', 'mod', 'moderator', 'staff', 'support',
  'system', 'tacticsguru',
]);

export function normalizeAlias(input: unknown): { alias: string; key: string } | 'invalidAlias' | 'reservedAlias' {
  if (typeof input !== 'string') return 'invalidAlias';
  const alias = input.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{1,22}[A-Za-z0-9]$/.test(alias)) return 'invalidAlias';
  const key = alias.toLowerCase();
  if (reserved.has(key.replace(/[ _-]/g, ''))) return 'reservedAlias';
  return { alias, key };
}
