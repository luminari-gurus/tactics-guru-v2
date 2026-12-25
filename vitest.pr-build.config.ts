import { defineConfig } from 'vitest/config';
import integration from './vitest.build.config.ts';

declare module 'vitest' {
  interface ProvidedContext {
    writeRootBundle?: boolean;
  }
}

// Only verify:pr opts into writing dist. Standalone integration runs stay in memory.
export default defineConfig({
  ...integration,
  test: { ...integration.test, provide: { writeRootBundle: true } },
});
