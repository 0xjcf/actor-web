import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin, type UserConfig, type ViteDevServer } from 'vite';
import { clientTracePlugin } from './client-trace-plugin';
import type { startMeshPongWebSocketHost } from './mesh-pong/modes/websocket-host';
import { storefrontReviewPlugin } from './parallel-sdlc-teams/storefront-host';
import { readModelConfig } from './parallel-sdlc-teams/storefront-host-contract';
import { analystLivePlugin } from './retail-analyst/lesson-host';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const actorWebRoot = path.resolve(currentDir, '..');
const MESH_PONG_WEBSOCKET_HELPER_PATH = '/__mesh-pong/websocket';

function jsonResponse(body: unknown) {
  return JSON.stringify(body, null, 2);
}

function sendJson(
  response: {
    statusCode: number;
    setHeader(name: string, value: string): void;
    end(body?: string): void;
  },
  statusCode: number,
  body: unknown
): void {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'application/json');
  response.end(jsonResponse(body));
}

function createMeshPongWebSocketHelperPlugin(): Plugin {
  let meshPongWebSocketServer: Awaited<ReturnType<typeof startMeshPongWebSocketHost>> | null = null;
  let meshPongWebSocketServerPromise: Promise<
    Awaited<ReturnType<typeof startMeshPongWebSocketHost>>
  > | null = null;

  async function ensureMeshPongWebSocketServer(
    server: ViteDevServer
  ): Promise<Awaited<ReturnType<typeof startMeshPongWebSocketHost>>> {
    if (meshPongWebSocketServer) {
      return meshPongWebSocketServer;
    }
    if (meshPongWebSocketServerPromise) {
      return meshPongWebSocketServerPromise;
    }

    // Resolve runtime workspace imports with Vite's aliases, not the config loader.
    meshPongWebSocketServerPromise = server
      .ssrLoadModule('/mesh-pong/modes/websocket-host.ts')
      .then((module) =>
        (module as typeof import('./mesh-pong/modes/websocket-host')).startMeshPongWebSocketHost()
      )
      .then((server) => {
        meshPongWebSocketServer = server;
        return server;
      })
      .finally(() => {
        meshPongWebSocketServerPromise = null;
      });

    return meshPongWebSocketServerPromise;
  }

  async function meshPongWebSocketStatus(server: ViteDevServer) {
    try {
      const started = await ensureMeshPongWebSocketServer(server);
      return {
        statusCode: 200,
        body: {
          state: 'ready',
          transportUrl: started.transportUrl,
          matchAddress: started.matchAddress,
        },
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Mesh Pong WebSocket helper failed to start.';
      return {
        statusCode: 503,
        body: {
          state: 'transport-failed',
          message,
          transportUrl: null,
        },
      };
    }
  }

  return {
    name: 'mesh-pong-websocket-helper',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = request.url ? new URL(request.url, 'http://127.0.0.1') : null;
        const pathname = url?.pathname;
        if (!pathname?.startsWith(MESH_PONG_WEBSOCKET_HELPER_PATH)) {
          next();
          return;
        }

        if (pathname === MESH_PONG_WEBSOCKET_HELPER_PATH && request.method === 'GET') {
          const result = await meshPongWebSocketStatus(server);
          sendJson(response, result.statusCode, result.body);
          return;
        }

        if (pathname === `${MESH_PONG_WEBSOCKET_HELPER_PATH}/flush` && request.method === 'POST') {
          try {
            const served = await ensureMeshPongWebSocketServer(server);
            await served.flush();
            sendJson(response, 200, { ok: true });
          } catch (error) {
            sendJson(response, 503, {
              state: 'transport-failed',
              message:
                error instanceof Error ? error.message : 'Mesh Pong WebSocket helper flush failed.',
              transportUrl: meshPongWebSocketServer?.transportUrl ?? null,
              matchAddress: meshPongWebSocketServer?.matchAddress ?? null,
            });
          }
          return;
        }

        sendJson(response, 404, {
          state: 'listener-missing',
          message: 'Mesh Pong WebSocket listener helper is unavailable.',
          transportUrl: null,
          matchAddress: null,
        });
      });
    },
  };
}

export default defineConfig(async ({ command, mode }): Promise<UserConfig> => {
  const { default: igniteJsx } = await import('@ignite-element/jsx-plugin/vite');
  // loadEnv gives exported shell values precedence over .env.local for the same key.
  const { ACTOR_WEB_LOCAL_API_KEY: analystApiKey, ...local } = loadEnv(mode, actorWebRoot, [
    'ACTOR_WEB_LOCAL_BASE_URL',
    'ACTOR_WEB_LOCAL_MODEL',
    'SDLC_MODEL',
    ...(command === 'serve' ? ['ACTOR_WEB_LOCAL_API_KEY'] : []),
  ]);
  const shared = readModelConfig({
    ACTOR_WEB_LOCAL_BASE_URL: local.ACTOR_WEB_LOCAL_BASE_URL,
    ACTOR_WEB_LOCAL_MODEL: local.ACTOR_WEB_LOCAL_MODEL,
  });
  return {
    root: currentDir,
    envDir: actorWebRoot,
    // Only validated, nonsecret endpoint and model fields enter the Mesh Pong bundle.
    define: { __MESH_LOCAL_PROFILE__: JSON.stringify(shared ?? null) },
    plugins: [
      igniteJsx(),
      storefrontReviewPlugin(readModelConfig(local)),
      analystLivePlugin(shared && { ...shared, apiKey: analystApiKey?.trim() || undefined }),
      clientTracePlugin(),
      createMeshPongWebSocketHelperPlugin(),
    ],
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
          find: '@actor-web/agent/runner',
          replacement: path.resolve(actorWebRoot, 'packages/actor-agent/src/runner.ts'),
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
    server: {
      fs: {
        allow: [actorWebRoot],
      },
    },
    worker: {
      format: 'es',
    },
    build: {
      outDir: path.resolve(currentDir, '../dist/examples'),
      emptyOutDir: false,
      rollupOptions: {
        input: {
          index: path.resolve(currentDir, 'index.html'),
          pingPong: path.resolve(currentDir, 'ping-pong/index.html'),
          retailAnalyst: path.resolve(currentDir, 'retail-analyst/index.html'),
          portableSpecialist: path.resolve(currentDir, 'portable-specialist/index.html'),
          parallelTeams: path.resolve(currentDir, 'parallel-sdlc-teams/index.html'),
          heldReceipt: path.resolve(currentDir, 'parallel-sdlc-teams/held-receipt.html'),
          loopbackReceipt: path.resolve(currentDir, 'parallel-sdlc-teams/loopback.html'),
          fasAgentLoop: path.resolve(currentDir, 'fas-agent-loop/index.html'),
          igniteHeadlessHost: path.resolve(currentDir, 'ignite-headless-host/index.html'),
          igniteHeadlessProvider: path.resolve(currentDir, 'ignite-headless-host/provider.html'),
          meshPong: path.resolve(currentDir, 'mesh-pong/ui/index.html'),
          'ignite-headless-host/ignite-headless-host.sw': path.resolve(
            currentDir,
            'ignite-headless-host/ignite-headless-host.sw.ts'
          ),
          'ignite-headless-host/worker-websocket-runtime': path.resolve(
            currentDir,
            'ignite-headless-host/worker-websocket-runtime.ts'
          ),
        },
        output: {
          entryFileNames: (chunkInfo) => {
            if (
              chunkInfo.name === 'ignite-headless-host/ignite-headless-host.sw' ||
              chunkInfo.name === 'ignite-headless-host/worker-websocket-runtime'
            ) {
              return '[name].js';
            }

            return 'assets/[name]-[hash].js';
          },
        },
      },
    },
  };
});
