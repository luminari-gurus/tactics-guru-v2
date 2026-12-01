import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  define: { __BATTLE_IMAGE_URLS__: '{}' },
  build: {
    ssr: 'src/server/leaderboard/main.ts',
    target: 'node24',
    outDir: 'dist-leaderboard',
    rolldownOptions: { output: { entryFileNames: 'leaderboard.mjs', chunkFileNames: 'assets/[name]-[hash].mjs' } },
  },
});
