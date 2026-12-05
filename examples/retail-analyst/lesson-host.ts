import type { IncomingMessage, ServerResponse } from 'node:http';
import { TLSSocket } from 'node:tls';
import type { Plugin } from 'vite';
import {
  ANALYST_LIVE_PATH,
  ANALYST_STREAM_MAX_BYTES,
  ANALYST_STREAM_TYPE,
  type LessonEvent,
} from './lesson-events.js';
import type { LocalAnalystConfig, runLiveLesson } from './lesson-live.js';

const loopbackAuthority = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/;

function isLocalSameOrigin(request: IncomingMessage): boolean {
  const { host, origin, 'sec-fetch-site': fetchSite } = request.headers;
  const address = request.socket.remoteAddress;
  const protocol = request.socket instanceof TLSSocket ? 'https' : 'http';
  return (
    (address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1') &&
    !!host &&
    loopbackAuthority.test(host) &&
    (fetchSite === undefined || fetchSite === 'same-origin') &&
    origin === `${protocol}://${host}`
  );
}

function reject(response: ServerResponse, status: number, message: string) {
  response.statusCode = status;
  response.setHeader('content-type', 'text/plain; charset=utf-8');
  if (status === 405) response.setHeader('allow', 'POST');
  if (!response.req.complete) response.setHeader('connection', 'close');
  response.end(message);
}

export function analystLiveMiddleware(
  config: LocalAnalystConfig | undefined,
  run: typeof runLiveLesson
) {
  let active = false;
  return async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    if (request.url?.split('?')[0] !== ANALYST_LIVE_PATH) return next();
    if (request.method !== 'POST') return reject(response, 405, 'Use POST for a live run.');
    if (!isLocalSameOrigin(request)) return reject(response, 403, 'Use the local gallery origin.');
    const headers = request.headers;
    if (
      request.url !== ANALYST_LIVE_PATH ||
      headers.authorization !== undefined ||
      headers['proxy-authorization'] !== undefined ||
      headers['transfer-encoding'] !== undefined ||
      (headers['content-length'] !== undefined && headers['content-length'] !== '0')
    ) {
      return reject(response, 400, 'This lesson accepts no inputs or credentials.');
    }
    if (!config) {
      return reject(
        response,
        503,
        'Check ACTOR_WEB_LOCAL_BASE_URL and ACTOR_WEB_LOCAL_MODEL for this gallery server.'
      );
    }
    if (active) return reject(response, 429, 'Another live Analyst run is active.');

    active = true;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    response.once('close', cancel);
    response.setHeader('content-type', `${ANALYST_STREAM_TYPE}; charset=utf-8`);
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    let bytes = 0;
    const write = (event: LessonEvent) => {
      if (controller.signal.aborted || response.writableEnded || response.destroyed) return;
      const line = `${JSON.stringify(event)}\n`;
      bytes += Buffer.byteLength(line);
      if (bytes > ANALYST_STREAM_MAX_BYTES) {
        response.end();
        cancel();
        return;
      }
      response.write(line);
    };
    try {
      response.flushHeaders();
      await run(config, write, controller.signal);
    } catch {
      write({ type: 'failed', message: 'The local Analyst runner could not start.' });
    } finally {
      if (!response.writableEnded && !response.destroyed) response.end();
      response.off('close', cancel);
      active = false;
    }
  };
}

export function analystLivePlugin(config: LocalAnalystConfig | undefined): Plugin {
  return {
    name: 'retail-analyst-live',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(
        analystLiveMiddleware(config, async (profile, observe, signal) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const host = (await Promise.race([
              server.ssrLoadModule('/retail-analyst/lesson-live.ts'),
              new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error('Analyst runner load timed out.')), 5000);
              }),
            ])) as typeof import('./lesson-live.js');
            signal.throwIfAborted();
            await host.runLiveLesson(profile, observe, signal);
          } finally {
            clearTimeout(timer);
          }
        })
      );
    },
  };
}
