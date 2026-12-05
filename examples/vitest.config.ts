import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const actorWebRoot = path.resolve(currentDir, '..');

export default defineConfig(async () => {
  const { default: igniteJsx } = await import('@ignite-element/jsx-plugin/vite');
  return {
    plugins: [igniteJsx()],
    resolve: {
      alias: [
        {
          find: '@actor-web/runtime/execution',
          replacement: path.resolve(
            actorWebRoot,
            'packages/actor-core-runtime/src/execution-entry.ts'
          ),
        },
        {
          find: '@actor-web/runtime/transport',
          replacement: path.resolve(
            actorWebRoot,
            'packages/actor-core-runtime/src/transport-entry.ts'
          ),
        },
        {
          find: '@actor-web/runtime/source',
          replacement: path.resolve(actorWebRoot, 'packages/actor-core-runtime/src/source.ts'),
        },
        {
          find: '@actor-web/agent/loop',
          replacement: path.resolve(actorWebRoot, 'packages/actor-agent/src/loop.ts'),
        },
        {
          find: '@actor-web/runtime/browser',
          replacement: path.resolve(actorWebRoot, 'packages/actor-core-runtime/src/browser.ts'),
        },
        {
          find: '@actor-web/runtime/node',
          replacement: path.resolve(actorWebRoot, 'packages/actor-core-runtime/src/node.ts'),
        },
        {
          find: '@actor-web/runtime/topology',
          replacement: path.resolve(
            actorWebRoot,
            'packages/actor-core-runtime/src/topology-entry.ts'
          ),
        },
        {
          find: '@actor-web/runtime/event-sourcing',
          replacement: path.resolve(
            actorWebRoot,
            'packages/actor-core-runtime/src/event-sourcing-entry.ts'
          ),
        },
        {
          find: '@actor-web/runtime',
          replacement: path.resolve(actorWebRoot, 'packages/actor-core-runtime/src/index.ts'),
        },
        {
          find: '@actor-web/agent/portable',
          replacement: path.resolve(actorWebRoot, 'packages/actor-agent/src/portable.ts'),
        },
        {
          find: '@actor-web/agent/runner',
          replacement: path.resolve(actorWebRoot, 'packages/actor-agent/src/runner.ts'),
        },
        {
          find: '@actor-web/agent/terminal',
          replacement: path.resolve(actorWebRoot, 'packages/actor-agent/src/terminal.ts'),
        },
        {
          find: '@actor-web/agent/zod',
          replacement: path.resolve(actorWebRoot, 'packages/actor-agent/src/zod.ts'),
        },
        {
          find: '@actor-web/agent',
          replacement: path.resolve(actorWebRoot, 'packages/actor-agent/src/index.ts'),
        },
        {
          find: '@actor-web/lattice',
          replacement: path.resolve(actorWebRoot, 'packages/actor-lattice/src/index.ts'),
        },
        {
          find: '@actor-web/labs-mesh',
          replacement: path.resolve(actorWebRoot, 'packages/actor-labs-mesh/src/index.ts'),
        },
      ],
    },
    test: {
      environment: 'happy-dom',
      globals: true,
      include: ['examples/**/*.test.ts'],
    },
  };
});
