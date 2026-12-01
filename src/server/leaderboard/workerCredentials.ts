import { readFileSync } from 'node:fs';

export function workerToken(filename: string): string {
  const token = readFileSync(filename, 'utf8').trim();
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new Error('Worker token must be 32–128 base64url characters');
  return token;
}
