import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { battleAssets } from './src/content/assets.ts';
import { regionalTerrainAssets } from './src/content/regionalTerrain.ts';
import { desertAssets } from './src/content/desertAssets.ts';
import { forestBossAssets } from './src/content/forestBosses.ts';
import { forestFamilyAssets } from './src/content/forestFamily.ts';
import { goblinFamilyAssets } from './src/content/goblinFamily.ts';
import { hobgoblinAssets } from './src/content/hobgoblin.ts';
import { cavernsFamilyAssets } from './src/content/cavernsFamily.ts';
import { quarryFamilyAssets } from './src/content/quarryFamily.ts';
import { graveyardFamilyAssets } from './src/content/graveyardFamily.ts';
import { emberWastesFamilyAssets } from './src/content/emberWastesFamily.ts';
import { winterTundraFamilyAssets } from './src/content/winterTundraFamily.ts';
import { sunscorchedDesertFamilyAssets } from './src/content/sunscorchedDesertFamily.ts';
import { stormCoastFamilyAssets } from './src/content/stormCoastFamily.ts';
import { shatteredCitadelFamilyAssets } from './src/content/shatteredCitadelFamily.ts';
import { wetlandsFamilyAssets } from './src/content/wetlandsFamily.ts';
import { resolveAppEntry } from './src/app/routes.ts';
import { APPLICATION_LOAD_FILES_MANIFEST, APPLICATION_LOAD_FILES_META } from './src/diagnostics/applicationLoadFailure.ts';

// Inlined in the existing nonce-bearing head script. A failed root module
// cannot run main.ts or its dynamic-import error handler.
function watchDungeonEntry() {
  function settled(event: Event) {
    const script = event.target;
    if (!(script instanceof HTMLScriptElement) || script !== document.querySelector('script[type="module"][src]')) return;
    document.removeEventListener('error', settled, true);
    document.removeEventListener('load', settled, true);
    if (event.type !== 'error') return;
    const recover = () => {
      const status = document.getElementById('fit-status');
      if (!status || document.getElementById('dungeon-screen')) return;
      status.setAttribute('role', 'alert');
      status.textContent = 'Dungeon could not load. Check your connection and try again.';
      const reload = document.createElement('button');
      reload.type = 'button';
      reload.textContent = 'Reload dungeon';
      reload.addEventListener('click', () => location.reload());
      status.after(reload);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', recover, { once: true });
    else recover();
  }
  document.addEventListener('error', settled, true);
  document.addEventListener('load', settled, true);
}

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0;

// Resolve Phaser's source once for both the production and dev dependency optimizers.
const phaserSource = resolve(dirname(createRequire(import.meta.url).resolve('phaser/package.json')), 'src');
const phaserDefines = {
  'typeof CANVAS_RENDERER': 'true',
  'typeof WEBGL_RENDERER': 'true',
  'typeof WEBGL_DEBUG': 'false',
  'typeof FEATURE_SOUND': 'true',
  global: 'globalThis',
};

// WebKit can retain a failed modulepreload across reloads (bug 270357).
// Let retryable entry/engine imports own their requests while keeping other dependency hints.
const battleEntryChunk = /^assets\/startBattleApp-[\w-]{8}\.js$/;
const dungeonEngineChunk = /(?:^|\/)(?:start|BattleScene)-[\w-]{8}\.js$/;

const gameAssets = Object.values({...battleAssets,...desertAssets,...regionalTerrainAssets,...hobgoblinAssets,...goblinFamilyAssets,...forestFamilyAssets,...forestBossAssets,...wetlandsFamilyAssets,...cavernsFamilyAssets,...quarryFamilyAssets,...graveyardFamilyAssets,...emberWastesFamilyAssets,...winterTundraFamilyAssets,...sunscorchedDesertFamilyAssets,...stormCoastFamilyAssets,...shatteredCitadelFamilyAssets});

// Keep the originals available in Git and Vite dev. Sprites in the same directory
// are runtime files, as is any source shared with another asset's runtime path.
function copyRuntimePublicFiles(): Plugin {
  const runtime = new Set(gameAssets.map(asset => resolve('public', asset.runtimePath.slice(1))));
  const originals = new Set(gameAssets
    .filter(asset => asset.kind === 'portrait' && /^public\/battle\/source\/[\w-]+_portrait\.png$/.test(asset.sourcePath)
      && asset.runtimePath.startsWith('/battle/portraits/'))
    .map(asset => resolve(asset.sourcePath))
    .filter(path => !runtime.has(path)));
  return {
    name: 'copy-runtime-public-files',
    apply: 'build',
    generateBundle(options, _bundle, isWrite) {
      if (!isWrite) return;
      const { root, publicDir, build } = this.environment.config;
      if (publicDir) cpSync(publicDir, resolve(root, options.dir ?? build.outDir), {
        recursive: true, filter: path => !originals.has(path),
      });
    },
  };
}

/** Start only the selected game route's required requests while its entry script loads. */
function gamePreloads(): Plugin {
  let base = '/', nonce: string | undefined;
  const imageUrls: Record<string, string> = {};
  const images: {fileName: string; source: Buffer}[] = [];
  return {
    name: 'game-startup-preloads',
    config(_config, {command}) {
      if (command === 'build') for (const asset of gameAssets) {
        const source = readFileSync(resolve('public', asset.runtimePath.slice(1)));
        const hash = createHash('sha256').update(source).digest('hex').slice(0,16);
        const fileName = `assets/${hash}${asset.runtimePath}`;
        images.push({fileName, source});
        imageUrls[asset.runtimePath] = '/' + fileName;
      }
      return {define: {__BATTLE_IMAGE_URLS__: JSON.stringify(imageUrls)}};
    },
    configResolved(config) { base = config.base; nonce = config.html?.cspNonce; },
    // After Vite drops the empty scripts of CSS-only chunks, so the manifest lists only shipped files.
    generateBundle: { order: 'post', handler(_options, bundle) {
      for (const image of images) this.emitFile({type: 'asset', ...image});
      const root = new URL(base, 'https://build.invalid').pathname;
      const code = Object.values(bundle).map(file => file.fileName)
        .filter(file => /^assets\/.+-[\w-]{8}\.(?:js|css)$/.test(file));
      this.emitFile({ type: 'asset', fileName: APPLICATION_LOAD_FILES_MANIFEST, source: JSON.stringify(code.sort()) });
      // Cloudflare Pages caps `_headers` at 100 rules. Hashed JS/CSS and unit art
      // already exceed that as per-file entries, so they share one `/assets/*` prefix.
      this.emitFile({ type: 'asset', fileName: '_headers', source:
        `${root}assets/*\n  Cache-Control: public, max-age=31536000, immutable\n` });
    }},
    transformIndexHtml: { order: 'post', handler(_html, {bundle}) {
      if (!bundle) return;
      const chunks = Object.values(bundle).filter(chunk => chunk.type === 'chunk');
      const entry = (source: string) => {
        const chunk = chunks.find(chunk => chunk.facadeModuleId?.replaceAll('\\', '/').endsWith('/' + source));
        if (!chunk) throw new Error(`Missing startup entry: ${source}`);
        return chunk.fileName;
      };
      const dependencies = (entries: string[]) => {
        const js = new Set<string>(), css = new Set<string>();
        const visit = (file: string) => {
          if (js.has(file)) return;
          const chunk = bundle[file];
          if (chunk?.type !== 'chunk') return;
          js.add(file);
          for (const style of chunk.viteMetadata?.importedCss ?? []) css.add(style);
          chunk.imports.forEach(visit);
        };
        entries.forEach(visit);
        return {js: [...js], css: [...css]};
      };
      const battleEntry = entry('src/app/startBattleApp.ts');
      const battle = dependencies([battleEntry, entry('src/phaser/start.ts')]);
      const plan = {
        base,
        battle: { ...battle, js: battle.js.filter(file => file !== battleEntry) },
        run: dependencies([entry('src/app/startRunApp.ts')]),
        images: Object.values(battleAssets).map(asset => imageUrls[asset.runtimePath].slice(1)),
        runImages: Object.values({...battleAssets,...desertAssets}).map(asset => imageUrls[asset.runtimePath].slice(1)),
      };
      // JSON is embedded as script text, never as executable content from a path.
      const data = JSON.stringify(plan).replaceAll('<', '\\u003c');
      const script = `(()=>{const p=${data},entry=(${resolveAppEntry.toString()})(location.pathname,location.search,p.base);if(entry.route==="dungeon"){(${watchDungeonEntry.toString()})();return}if(entry.route!=="battle"&&entry.route!=="run")return;const run=entry.route==="run",route=run?p.run:p.battle,nonce=document.currentScript?.nonce;const add=(file,rel,as)=>{const link=document.createElement("link");link.rel=rel;link.href=p.base+file;if(as!=="image")link.crossOrigin="";if(as)link.as=as;if(nonce)link.nonce=nonce;document.head.appendChild(link)};route.js.forEach(file=>add(file,"modulepreload"));route.css.forEach(file=>add(file,"preload","style"));const scene=new URLSearchParams(location.search).get("scene");if(run||(scene!=="proof"&&scene!=="content-smoke"))(run?p.runImages:p.images).forEach(file=>add(file,"preload","image"))})();`;
      return [
        { tag: 'meta', attrs: { name: APPLICATION_LOAD_FILES_META, content: chunks.map(chunk => chunk.fileName).sort().join(' ') } },
        { tag: 'script', attrs: {'data-game-preloads': true, ...(nonce === undefined ? {} : {nonce})}, children: script, injectTo: 'head-prepend' },
      ];
    }},
  };
}

export default defineConfig({
  plugins: [gamePreloads(), copyRuntimePublicFiles()],
  build: {
    copyPublicDir: false,
    sourcemap: process.env.POSTHOG_SOURCEMAPS === 'true' ? 'hidden' : false,
    modulePreload: {
      resolveDependencies: (filename, dependencies) => dependencies.filter(file => !battleEntryChunk.test(file) &&
        !(dungeonEngineChunk.test(filename) && dungeonEngineChunk.test(file))),
    },
  },
  resolve: { alias: [
    { find: /^phaser$/, replacement: resolve('src/phaser/engine.js') },
    { find: 'phaser-source', replacement: phaserSource },
  ] },
  // Vite's dev dependency optimizer does not inherit the top-level define map.
  optimizeDeps: { rolldownOptions: { transform: { define: phaserDefines } } },
  define: { __BUILD_INFO__: JSON.stringify({ commit, dirty }), ...phaserDefines },
});
