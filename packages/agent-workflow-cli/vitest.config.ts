import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@actor-web/runtime/execution': new URL(
        '../actor-core-runtime/src/execution-entry.ts',
        import.meta.url
      ).pathname,
      '@actor-web/runtime/transport': new URL(
        '../actor-core-runtime/src/transport-entry.ts',
        import.meta.url
      ).pathname,
      '@actor-web/runtime/source': new URL('../actor-core-runtime/src/source.ts', import.meta.url)
        .pathname,
      '@actor-web/agent/loop': new URL('../actor-agent/src/loop.ts', import.meta.url).pathname,
      '@actor-web/agent': new URL('../actor-agent/src/index.ts', import.meta.url).pathname,
      '@actor-web/runtime/browser': new URL('../actor-core-runtime/src/browser.ts', import.meta.url)
        .pathname,
      '@actor-web/runtime/node': new URL('../actor-core-runtime/src/node.ts', import.meta.url)
        .pathname,
      '@actor-web/runtime/topology': new URL(
        '../actor-core-runtime/src/topology-entry.ts',
        import.meta.url
      ).pathname,
      '@actor-web/runtime': new URL('../actor-core-runtime/src/index.ts', import.meta.url).pathname,
    },
  },
  test: {
    environment: 'node', // CLI package runs in Node environment
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    include: ['src/**/*.{test,spec}.{js,ts}', 'tests/**/*.{test,spec}.{js,ts}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: ['node_modules/', '**/*.d.ts', '**/*.config.*'],
    },
  },
});
