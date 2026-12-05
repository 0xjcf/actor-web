import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/index.ts', 'src/loop.ts', 'src/runner.ts', 'src/terminal.ts'],
    format: ['cjs', 'esm'],
    platform: 'browser',
    // A raw runner failure uses the root error constructor in either format.
    splitting: true,
  },
  {
    entry: ['src/portable.ts', 'src/zod.ts'],
    format: ['cjs', 'esm'],
    external: ['zod'],
    dts: { compilerOptions: { composite: false, paths: {} } },
  },
]);
