import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  define: { __BATTLE_IMAGE_URLS__: '{}' },
  build: {
    ssr: true,
    target: 'node24',
    outDir: 'dist-leaderboard',
    rolldownOptions: {
      input: { leaderboard: 'src/server/leaderboard/main.ts', 'trade-proof': 'src/server/leaderboard/tradeWorker.ts' },
      output: { entryFileNames: '[name].mjs', chunkFileNames: 'assets/[name]-[hash].mjs' },
    },
  },
});
