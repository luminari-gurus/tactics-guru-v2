import { defineConfig } from 'vitest/config';
import integration from './vitest.build.config.ts';

declare module 'vitest' {
  interface ProvidedContext {
    writeRootBundle?: boolean;
  }
}

// Only verify:pr opts into writing dist. Standalone and full integrations write only a temporary prefix bundle.
export default defineConfig({
  ...integration,
  test: { ...integration.test, provide: { writeRootBundle: true } },
});
