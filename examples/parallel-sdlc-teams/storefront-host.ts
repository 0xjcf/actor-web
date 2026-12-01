import type { IncomingMessage, ServerResponse } from 'node:http';
import { TLSSocket } from 'node:tls';
import type { Plugin } from 'vite';
import {
  failure,
  type ModelConfig,
  parseReviewTask,
  type ReviewResult,
} from './storefront-host-contract.js';
import type { runStorefrontReview } from './storefront-host-review.js';

export const STOREFRONT_REVIEW_PATH = '/__sdlc/review';
const MAX_BODY_BYTES = 12 * 1024;
const BODY_TIMEOUT_MS = 2000;
const LOADER_TIMEOUT_MS = 4000;
const MAX_ACTIVE_REQUESTS = 2;
const loopbackAuthority = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/;

function isLocalSameOrigin(request: IncomingMessage): boolean {
  const { remoteAddress } = request.socket;
  const { host, origin, 'sec-fetch-site': fetchSite } = request.headers;
  if (
    (remoteAddress !== '127.0.0.1' &&
      remoteAddress !== '::1' &&
      remoteAddress !== '::ffff:127.0.0.1') ||
    !host ||
    !loopbackAuthority.test(host) ||
    (fetchSite !== undefined && fetchSite !== 'same-origin')
  ) {
    return false;
  }
  const protocol = request.socket instanceof TLSSocket ? 'https' : 'http';
  return origin === `${protocol}://${host}`;
}

function send(response: ServerResponse, { status, body }: ReviewResult): void {
  if (response.destroyed || response.writableEnded) return;
  response.statusCode = status;
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  if (status === 405) response.setHeader('allow', 'POST');
  if (!response.req.complete) response.setHeader('connection', 'close');
  response.end(JSON.stringify(body));
}

type BodyRead = { kind: 'read'; body: unknown } | { kind: 'large' | 'timeout' | 'invalid' };

function readBody(request: IncomingMessage): Promise<BodyRead> {
  const contentLength = request.headers['content-length'];
  if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
    return Promise.resolve({ kind: 'large' });
  }
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const settle = (result: BodyRead) => {
      clearTimeout(timer);
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('error', onError);
      request.off('close', onError);
      resolve(result);
    };
    const onError = () => settle({ kind: 'invalid' });
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        request.pause();
        settle({ kind: 'large' });
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
        settle({ kind: 'read', body: JSON.parse(text) as unknown });
      } catch {
        onError();
      }
    };
    const timer = setTimeout(() => {
      request.pause();
      settle({ kind: 'timeout' });
    }, BODY_TIMEOUT_MS);
    request.on('data', onData);
    request.once('end', onEnd);
    request.once('error', onError);
    request.once('close', onError);
  });
}

type Handler = (
  task: Parameters<typeof runStorefrontReview>[0],
  config: ModelConfig,
  signal: AbortSignal
) => Promise<ReviewResult>;

export function storefrontReviewMiddleware(config: ModelConfig | undefined, review: Handler) {
  let active = 0;
  return async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    if (request.url?.split('?')[0] !== STOREFRONT_REVIEW_PATH) {
      next();
      return;
    }
    if (request.method !== 'POST') {
      send(response, failure(405, 'METHOD_DENIED', 'Use POST for a local review.'));
      return;
    }
    if (!isLocalSameOrigin(request)) {
      send(
        response,
        failure(403, 'ORIGIN_DENIED', 'Use the same loopback origin as the dashboard.')
      );
      return;
    }
    if (
      request.url !== STOREFRONT_REVIEW_PATH ||
      request.headers.authorization !== undefined ||
      request.headers['proxy-authorization'] !== undefined
    ) {
      send(
        response,
        failure(400, 'REQUEST_SCOPE_INVALID', 'Review arguments must be in the JSON body.')
      );
      return;
    }
    if (
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        request.headers['content-type'] ?? ''
      ) ||
      (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity')
    ) {
      send(response, failure(415, 'CONTENT_TYPE_DENIED', 'Send uncompressed UTF-8 JSON.'));
      return;
    }
    if (!config) {
      send(
        response,
        failure(
          503,
          'LOCAL_MODEL_NOT_CONFIGURED',
          'Check ACTOR_WEB_LOCAL_BASE_URL and ACTOR_WEB_LOCAL_MODEL in .env.local, or both SDLC_MODEL overrides.'
        )
      );
      return;
    }
    if (active >= MAX_ACTIVE_REQUESTS) {
      send(response, failure(429, 'REVIEW_BUSY', 'The local review host is busy.'));
      return;
    }

    active++;
    const controller = new AbortController();
    const onClose = () => controller.abort();
    response.once('close', onClose);
    try {
      const read = await readBody(request);
      if (read.kind === 'large') {
        send(
          response,
          failure(413, 'BODY_TOO_LARGE', 'The review request exceeded the byte limit.')
        );
        return;
      }
      if (read.kind === 'timeout') {
        send(response, failure(408, 'BODY_TIMEOUT', 'The review request body timed out.'));
        return;
      }
      const task = read.kind === 'read' ? parseReviewTask(read.body) : undefined;
      if (!task) {
        send(
          response,
          failure(
            400,
            'EVIDENCE_SCOPE_INVALID',
            'The request did not match this ticket’s allowed review evidence.'
          )
        );
        return;
      }
      controller.signal.throwIfAborted();
      send(response, await review(task, config, controller.signal));
    } catch {
      send(
        response,
        failure(503, 'REVIEW_HOST_UNAVAILABLE', 'The local review host could not start.')
      );
    } finally {
      active--;
      response.off('close', onClose);
    }
  };
}

export function storefrontReviewPlugin(config: ModelConfig | undefined): Plugin {
  return {
    name: 'storefront-local-review',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(
        storefrontReviewMiddleware(config, async (task, config, signal) => {
          // The dev server, not the config loader, resolves runtime workspace aliases.
          let timeout: ReturnType<typeof setTimeout> | undefined;
          let host: typeof import('./storefront-host-review.js');
          try {
            host = (await Promise.race([
              server.ssrLoadModule('/parallel-sdlc-teams/storefront-host-review.ts'),
              new Promise<never>((_resolve, reject) => {
                timeout = setTimeout(
                  () => reject(new Error('Review runner load timed out.')),
                  LOADER_TIMEOUT_MS
                );
              }),
            ])) as typeof import('./storefront-host-review.js');
          } finally {
            clearTimeout(timeout);
          }
          return host.runStorefrontReview(task, config, signal, (phase, fields) => {
            server.config.logger.info(`[sdlc:review] ${phase} ${JSON.stringify(fields)}`);
          });
        })
      );
    },
  };
}
