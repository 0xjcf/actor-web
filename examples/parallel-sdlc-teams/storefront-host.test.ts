// @vitest-environment node
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createLogger, createServer as createViteServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import { STOREFRONT_REVIEW_PATH } from './storefront-host.js';
import { bindingOf, type ReviewTask, readModelConfig } from './storefront-host-contract.js';
import { runStorefrontReview } from './storefront-host-review.js';

const checkout = {
  taskId: 'checkout',
  taskRevision: 4,
  candidateId: '12345678-1234-4234-8234-123456789abc-candidate',
  taskRequest:
    'Retain the original order if the customer re-sends a submission after losing the confirmation.',
  instruction: 'Review from the test receipts and candidate.',
  candidate: 'return existingOrder ?? createOrder();',
  checks: [
    { id: 'double-click', observations: 'Both submissions resolve to order-1.' },
    {
      id: 'lost-confirmation-retry',
      observations: 'Initial order-1 (response lost), retry order-1, count 1.',
    },
  ],
} as const satisfies ReviewTask;

const profile = {
  taskId: 'profile',
  taskRevision: 2,
  candidateId: '12345678-1234-4234-8234-123456789abd-candidate',
  taskRequest: 'Keep the latest edit and saved status when an older save finishes last.',
  instruction: 'Review only the checks.',
  checks: [
    {
      id: 'out-of-order-save',
      observations: 'Revisions 1 and 2; 2 returned first; visible New, saved.',
    },
  ],
} as const satisfies ReviewTask;

function assistant(content: string, finishReason = 'stop', extra = {}) {
  return {
    choices: [{ finish_reason: finishReason, message: { role: 'assistant', content, ...extra } }],
  };
}

async function listen(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No local test port.');
  return `http://127.0.0.1:${address.port}`;
}

function close(server: Server) {
  return new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
}

describe('storefront local review host', () => {
  it('admits only same-origin scoped JSON and sends Profile only granted evidence through Vite', async () => {
    const outbound: { url: string | undefined; body: Record<string, unknown> }[] = [];
    const traces: string[] = [];
    const localProvider = createServer(async (request, response) => {
      const body = JSON.parse(Buffer.concat(await request.toArray()).toString('utf8')) as Record<
        string,
        unknown
      >;
      outbound.push({ url: request.url, body });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(
          assistant(
            JSON.stringify({
              ...bindingOf(profile),
              decision: 'approve',
              reason: 'The newer edit remained visible and saved.',
              citations: ['out-of-order-save'],
            })
          )
        )
      );
    });
    vi.stubEnv('SDLC_MODEL_BASE_URL', `${await listen(localProvider)}/v1`);
    vi.stubEnv('SDLC_MODEL', 'fake-reviewer');
    const logger = createLogger('silent');
    logger.info = (message) => traces.push(message);
    let vite: Awaited<ReturnType<typeof createViteServer>> | undefined;
    let host: Server | undefined;
    try {
      vite = await createViteServer({
        configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
        server: { middlewareMode: true, hmr: false, watch: null },
        optimizeDeps: { noDiscovery: true, include: [] },
        customLogger: logger,
      });
      // Compile the real SSR module during fixture setup, outside the request's load deadline.
      await vite.ssrLoadModule('/parallel-sdlc-teams/storefront-host-review.ts');
      host = createServer(vite.middlewares);
      const origin = await listen(host);
      const endpoint = `${origin}${STOREFRONT_REVIEW_PATH}`;
      const headers = {
        origin,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      };
      const send = (body: unknown, override = {}) =>
        fetch(endpoint, {
          method: 'POST',
          headers: { ...headers, ...override },
          body: JSON.stringify(body),
        });

      expect((await fetch(endpoint)).status).toBe(405);
      expect((await send(profile, { origin: 'http://localhost:9123' })).status).toBe(403);
      expect((await send(profile, { 'sec-fetch-site': 'same-site' })).status).toBe(403);
      expect((await send(profile, { 'content-type': 'text/plain' })).status).toBe(415);
      expect((await send({ ...profile, candidate: null })).status).toBe(400);
      expect((await send({ ...profile, checks: checkout.checks.slice(0, 1) })).status).toBe(400);
      expect((await send({ ...profile, taskRevision: 1 })).status).toBe(400);
      expect((await send({ ...profile, providerUrl: 'http://127.0.0.1:5000' })).status).toBe(400);
      expect((await send({ ...profile, taskRequest: 'x'.repeat(13_000) })).status).toBe(413);
      expect(outbound).toHaveLength(0);

      const accepted = await send(profile);
      const result = await accepted.json();
      expect(accepted.status, JSON.stringify(result)).toBe(200);
      expect(result).toEqual({
        ...bindingOf(profile),
        decision: 'approve',
        reason: 'The newer edit remained visible and saved.',
        citations: ['out-of-order-save'],
        model: 'fake-reviewer',
        callId: expect.any(String),
        elapsedMs: expect.any(Number),
      });
      expect(outbound).toEqual([
        {
          url: '/v1/chat/completions',
          body: {
            model: 'fake-reviewer',
            messages: [
              { role: 'system', content: expect.stringContaining('No tools are available') },
              { role: 'user', content: expect.any(String) },
            ],
            response_format: { type: 'json_object' },
            max_tokens: 768,
            temperature: 0,
            stream: false,
          },
        },
      ]);
      const messages = outbound[0]?.body.messages as { role: string; content: string }[];
      expect(JSON.parse(messages[1].content)).toEqual(profile);
      expect(traces.filter((line) => line.startsWith('[sdlc:review] dispatch '))).toHaveLength(1);
      expect(traces.filter((line) => line.startsWith('[sdlc:review] settled '))).toHaveLength(1);
      expect(traces.join('\n')).not.toContain(profile.checks[0].observations);
    } finally {
      vi.unstubAllEnvs();
      if (host) await close(host);
      await vite?.close();
      await close(localProvider);
    }
  }, 30_000);

  it.each([
    '',
    'https://service.example.net/v1',
    'http://127.0.0.1@service.example.net/v1',
    'http://user:secret@127.0.0.1/v1',
    'http://127.0.0.1/v1?key=secret',
    'http://127.0.0.1/v1#fragment',
    'http://127.1/v1',
    'http://127.0.0.1/../v1',
  ])('rejects unsafe provider configuration %j', (base) => {
    expect(
      readModelConfig({ SDLC_MODEL_BASE_URL: base, SDLC_MODEL: 'fake-reviewer' })
    ).toBeUndefined();
  });

  it('uses shared settings by default but does not mix a partial legacy pair into them', () => {
    const shared = {
      ACTOR_WEB_LOCAL_BASE_URL: 'http://127.0.0.1:9876/v1',
      ACTOR_WEB_LOCAL_MODEL: 'local-model',
    };
    expect(readModelConfig(shared)).toEqual({
      endpoint: 'http://127.0.0.1:9876/v1/chat/completions',
      model: 'local-model',
    });
    expect(readModelConfig({ ...shared, SDLC_MODEL: 'old' })).toBeUndefined();
    expect(
      readModelConfig({
        ...shared,
        SDLC_MODEL_BASE_URL: 'http://127.0.0.1:4567',
        SDLC_MODEL: 'old',
      })
    ).toEqual({
      endpoint: 'http://127.0.0.1:4567/v1/chat/completions',
      model: 'old',
    });
  });

  it('normalizes localhost to a literal and supports IPv6', () => {
    expect(
      readModelConfig({ SDLC_MODEL_BASE_URL: 'http://localhost:4567/v1/', SDLC_MODEL: 'fake' })
    ).toEqual({ endpoint: 'http://127.0.0.1:4567/v1/chat/completions', model: 'fake' });
    expect(
      readModelConfig({ SDLC_MODEL_BASE_URL: 'http://[::1]:4567', SDLC_MODEL: 'fake' })
    ).toEqual({ endpoint: 'http://[::1]:4567/v1/chat/completions', model: 'fake' });
  });

  const config = { endpoint: 'http://127.0.0.1:9000/v1/chat/completions', model: 'fake-reviewer' };
  const checkoutClaim = {
    ...bindingOf(checkout),
    decision: 'approve',
    reason: 'The supplied checks prove the fix.',
    citations: ['double-click'],
  };
  const checkoutPartial = { ...checkout, checks: checkout.checks.slice(0, 1) };

  async function reviewWith(task: ReviewTask, providerPayload: unknown) {
    const fetchModel = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json(providerPayload));
    const log = vi.fn();
    const result = await runStorefrontReview(
      task,
      config,
      new AbortController().signal,
      log,
      fetchModel
    );
    expect(fetchModel).toHaveBeenCalledTimes(1);
    expect(fetchModel).toHaveBeenCalledWith(
      config.endpoint,
      expect.objectContaining({ method: 'POST', credentials: 'omit', redirect: 'error' })
    );
    expect(log.mock.calls.map(([phase]) => phase)).toEqual(['dispatch', 'settled']);
    return result;
  }

  it('keeps a genuine hold on incomplete Checkout evidence without adding missing facts', async () => {
    const decision = {
      ...checkoutClaim,
      decision: 'hold',
      reason: 'Test a retry after the first confirmation is lost.',
    };
    const result = await reviewWith(checkoutPartial, assistant(JSON.stringify(decision)));
    expect(result).toMatchObject({ status: 200, body: decision });
  });

  it('preserves a correctly bound but unsupported approval only as rejected model output', async () => {
    const result = await reviewWith(checkoutPartial, assistant(JSON.stringify(checkoutClaim)));
    expect(result).toMatchObject({
      status: 502,
      body: {
        error: { code: 'REVIEW_COVERAGE_MISSING' },
        callId: expect.any(String),
        modelOutput: {
          decision: 'approve',
          reason: checkoutClaim.reason,
          citations: ['double-click'],
        },
      },
    });
    expect(result.body).not.toHaveProperty('decision');
  });

  it.each([{ taskId: 'profile' }, { taskRevision: 3 }, { candidateId: profile.candidateId }])(
    'refuses incorrect model echo without laundering it: %j',
    async (changed) => {
      const result = await reviewWith(
        checkout,
        assistant(JSON.stringify({ ...checkoutClaim, ...changed }))
      );
      expect(result).toMatchObject({
        status: 502,
        body: { error: { code: 'REVIEW_BINDING_MISMATCH' }, callId: expect.any(String) },
      });
      expect(result.body).not.toHaveProperty('modelOutput');
    }
  );

  it.each([
    [assistant('{malformed'), 'REVIEW_OUTPUT_INVALID'],
    [
      assistant(JSON.stringify({ ...checkoutClaim, citations: ['out-of-order-save'] })),
      'REVIEW_CITATIONS_INVALID',
    ],
    [assistant(JSON.stringify(checkoutClaim), 'length'), 'REVIEW_PROVIDER_RESPONSE_INVALID'],
    [
      assistant(JSON.stringify(checkoutClaim), 'stop', { tool_calls: [{}] }),
      'REVIEW_PROVIDER_RESPONSE_INVALID',
    ],
    [
      assistant(JSON.stringify(checkoutClaim), 'stop', { refusal: 'no' }),
      'REVIEW_PROVIDER_RESPONSE_INVALID',
    ],
    [assistant('a'.repeat(65_536)), 'REVIEW_PROVIDER_RESPONSE_INVALID'],
  ])('counts and refuses invalid provider or model output (%#)', async (payload, code) => {
    const result = await reviewWith(checkout, payload);
    expect(result).toMatchObject({
      status: 502,
      body: { error: { code }, callId: expect.any(String) },
    });
  });

  it('aborts an overdue provider, counts the one attempted call, and does not retry', async () => {
    const fetchModel = vi.fn<typeof fetch>().mockImplementation(
      async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        })
    );
    const log = vi.fn();
    const result = await runStorefrontReview(
      checkout,
      config,
      new AbortController().signal,
      log,
      fetchModel,
      20
    );
    expect(result).toMatchObject({
      status: 504,
      body: { error: { code: 'REVIEW_TIMEOUT' }, callId: expect.any(String) },
    });
    expect(fetchModel).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.map(([phase]) => phase)).toEqual(['dispatch', 'settled']);
  });
});
