import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The plugin's own tests (`npm test` here), as SignalK's plugin CI and the plugin registry run them
// from this directory; the repository root's `npm test` runs them with everything else.
export default defineConfig({
  resolve: {
    // Test against the workspace sources, not the built dist of @esphelm/schema.
    alias: {
      '@esphelm/schema': fileURLToPath(new URL('../schema/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
  },
});
