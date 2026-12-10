import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { previewCommand } from '../../src/domain/battle';
import { hashJson } from '../../src/domain/contentIdentity';
import { catalogFixture } from './fixtures/contentContract';
import type { ContentCatalog } from '../../src/content/types';

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return '{' + Object.entries(v).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([key,value]) => `${JSON.stringify(key)}:${canonical(value)}`).join(',') + '}';
  return JSON.stringify(v);
}
for (const text of ['plain', 'é元宝', '🌲⚔️', 'x'.repeat(2000), '\ud800']) it(`content SHA256 agrees with independent Node oracle for ${JSON.stringify(text.slice(0,10))}`, () => {
  const catalog: ContentCatalog = { ...catalogFixture, assets: { ...catalogFixture.assets,
    'asset:fixture_grass': { ...catalogFixture.assets['asset:fixture_grass'], provenance: { ...catalogFixture.assets['asset:fixture_grass'].provenance, prompt: text } } } };
  const expected = 'sha256:' + createHash('sha256').update(canonical(catalog), 'utf8').digest('hex');
  expect(hashJson(catalog)).toBe(expected);
});
it('command validation rejects getter fields without evaluating them', () => {
  for (const key of ['type','unitId','to']) {
    const command = { type:'move', unitId:1, to:{x:0,y:0} };
    Object.defineProperty(command,key,{enumerable:true,get(){throw Error('accessor executed');}});
    expect(previewCommand(null,command,catalogFixture)).toEqual({ok:false,reason:'malformedCommand'});
  }
});
function domainFiles(entries: readonly string[]): string[] {
  const files: string[] = [];
  for (const entry of entries) {
    const full = resolve(entry);
    if (statSync(full).isDirectory()) {
      for (const item of readdirSync(full, { withFileTypes: true })) {
        const next = resolve(full, item.name);
        if (item.isDirectory()) files.push(...domainFiles([next]));
        else if (item.name.endsWith('.ts')) files.push(next);
      }
    } else if (full.endsWith('.ts')) files.push(full);
  }
  return files;
}
// Keep this guard dependency-free (including when using the native TypeScript compiler).
// It is a static regression check, not a sandbox for arbitrary JavaScript.
const nondeterministic = /\b(?:new\s+Date\b|Math\s*(?:\.\s*random\b|\[\s*['"\x60]random['"\x60]\s*\])|(?:Date|performance)\s*(?:\.\s*now\b|\[\s*['"\x60]now['"\x60]\s*\])|crypto\s*(?:\.\s*(?:randomUUID|getRandomValues)\b|\[\s*['"\x60](?:randomUUID|getRandomValues)['"\x60]\s*\]))/;
function boundaryViolations(source: string, file: string, allowed: ReadonlySet<string>): string[] {
  const violations: string[] = [];
  if (nondeterministic.test(source)) violations.push('entropy or wall-clock access');
  // Static module specifiers must follow an import/export clause, not prose containing "from".
  // Only dynamic imports may use a template literal as the module specifier.
  const imports = /(?:\b(?:import|export)\s+(?:[\w$*,{}\s]+?\s+from\s*)?(['"])([^'"\r\n]+)\1|\b(?:import|require)\s*\(\s*(['"\x60])([^'"\x60\r\n]+)\3)/g;
  for (const match of source.matchAll(imports)) {
    const specifier = match[2] ?? match[4];
    if (!/^\.{1,2}\//.test(specifier)) {
      violations.push('non-relative import: ' + specifier);
      continue;
    }
    const target = resolve(dirname(file), specifier);
    const candidates = [target, target + '.ts', target.replace(/\.js$/, '.ts'), resolve(target, 'index.ts')];
    if (!candidates.some(candidate => allowed.has(candidate))) violations.push('import outside pure modules: ' + specifier);
  }
  return violations;
}
it('rejects common entropy and import boundary bypasses', () => {
  const file = resolve('src/domain/example.ts');
  const allowed = new Set([file, resolve('src/map/movement.ts'), resolve('src/terrain/materials.ts')]);
  for (const source of [
    "Math['random']()", 'new Date', 'Date.now()', 'performance["now"]()',
    'crypto["randomUUID"]()', 'crypto.getRandomValues(bytes)',
    "import( 'node:crypto')", "import 'node:fs'", "export { x } from '../app/session'",
    "import type { X } from '../app/session'", "import('../map/view')",
    "import {\n x,\n y\n} from '../app/session'", "export * from '../app/session'",
  ]) expect(boundaryViolations(source, file, allowed), source).not.toEqual([]);
  for (const source of [
    "import { move } from '../map/movement'", "import('../map/movement.js')",
    "import type { TerrainId } from '../terrain/materials'",
    "import type { X } from './example'", 'Math.floor(3.5)',
    '// Quarry `glass_squire` is a different unit from `glass_viper`.',
    '// Different unit from "glass_viper".',
  ]) expect(boundaryViolations(source, file, allowed), source).toEqual([]);
});
it('pure domain/content/geometry/map modules have no entropy, wall-clock or out-of-boundary imports', () => {
  const config = JSON.parse(readFileSync(resolve('tsconfig.domain.json'), 'utf8'));
  const files = domainFiles(config.include);
  expect(files.length).toBeGreaterThan(0);
  const allowed = new Set(files);
  const violations = files.flatMap(file => boundaryViolations(readFileSync(file, 'utf8'), file, allowed)
    .map(violation => `${file}: ${violation}`));
  expect(violations.join('\n')).toBe('');
});
it('mechanically typechecks domain/content without DOM or Node ambient types', () => {
  const config=JSON.parse(readFileSync(resolve('tsconfig.domain.json'),'utf8'));
  expect(config.compilerOptions.lib).toEqual(['ES2022']);
  expect(config.compilerOptions.types).toEqual([]);
  const pkg=JSON.parse(readFileSync(resolve('package.json'),'utf8'));
  expect(pkg.scripts.typecheck).toContain('tsconfig.domain.json');
});
