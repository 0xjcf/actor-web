// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';
import { afterEach, expect, test, vi } from 'vitest';
import { ANALYST_LIVE_PATH, type LessonEvent } from './lesson-events.js';
import { analystLiveMiddleware } from './lesson-host.js';
import { runLiveLesson } from './lesson-live.js';

const servers: Server[] = [];

async function serve(listener: RequestListener) {
  const server = createServer(listener).listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener.');
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      return closed;
    })
  );
});

test('the gallery keeps Bearer credentials upstream and exposes only the HTTP receipt', async () => {
  const apiKey = randomUUID();
  let deniedStatus = 401;
  let redirect = false;
  const authSeen: boolean[] = [];
  const redirected = vi.fn();
  const provider = await serve((request, response) => {
    if (request.url === '/redirected') {
      redirected();
      response.writeHead(500).end();
      return;
    }
    const authorized = request.headers.authorization === `Bearer ${apiKey}`;
    authSeen.push(authorized);
    request.resume();
    if (!authorized) {
      response.writeHead(deniedStatus, { 'x-upstream-private': apiKey }).end(apiKey);
      return;
    }
    if (redirect) {
      response.writeHead(307, { location: '/redirected' }).end();
      return;
    }
    const content = JSON.stringify({ hypotheses: [], causation: 'not-established' });
    response
      .writeHead(200, { 'content-type': 'application/json', 'x-upstream-private': apiKey })
      .end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
  });
  const profile = { endpoint: `${provider}/v1/chat/completions`, model: 'fixture-local' };
  const requestLesson = async (key?: string): Promise<LessonEvent[]> => {
    const handler = analystLiveMiddleware({ ...profile, apiKey: key }, runLiveLesson);
    const origin = await serve((request, response) => {
      void handler(request, response, () => response.writeHead(404).end());
    });
    const response = await fetch(origin + ANALYST_LIVE_PATH, {
      method: 'POST',
      headers: { origin },
    });
    expect(response.status).toBe(200);
    expect(response.headers.has('x-upstream-private')).toBe(false);
    const body = await response.text();
    expect(body.includes(apiKey)).toBe(false);
    return body
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  };

  for (const status of [401, 403]) {
    deniedStatus = status;
    const events = await requestLesson();
    expect(events[2]).toMatchObject({
      type: 'provider-failed',
      code: 'LLM_PROVIDER_UNAVAILABLE',
      upstreamStatus: status,
    });
    expect(events.at(-1)).toMatchObject({
      type: 'failed',
      message: expect.stringContaining('ACTOR_WEB_LOCAL_API_KEY'),
    });
  }
  const accepted = await requestLesson(apiKey);
  expect(accepted[2]).toMatchObject({ type: 'returned', upstreamStatus: 200 });
  expect(accepted.at(-1)).toMatchObject({ type: 'complete' });

  redirect = true;
  const blocked = await requestLesson(apiKey);
  expect(blocked[2]).toMatchObject({ type: 'provider-failed', upstreamStatus: 307 });
  expect(redirected).not.toHaveBeenCalled();
  expect(authSeen).toEqual([false, false, true, true]);
});

test('the live adapter rejects a non-loopback destination before sending credentials', async () => {
  await expect(
    runLiveLesson(
      { endpoint: 'https://example.invalid/v1', model: 'fixture-local', apiKey: randomUUID() },
      vi.fn(),
      new AbortController().signal
    )
  ).rejects.toThrow('Expected a loopback');
});

test('the dev route only accepts a bodyless same-origin call and cancels on disconnect', async () => {
  const ended = vi.fn();
  const run = vi.fn<typeof runLiveLesson>(async (_config, observe, signal) => {
    observe({ type: 'returned', callId: 'fixture', durationMs: 1 });
    await once(signal, 'abort');
    ended();
  });
  const handler = analystLiveMiddleware({ endpoint: 'unused', model: 'unused' }, run);
  const origin = await serve((request, response) => {
    void handler(request, response, () => response.writeHead(404).end());
  });
  const target = origin + ANALYST_LIVE_PATH;
  const post = { method: 'POST', headers: { origin } };
  expect((await fetch(target)).status).toBe(405);
  expect((await fetch(target, { method: 'POST' })).status).toBe(403);
  expect(
    (await fetch(target, { method: 'POST', headers: { origin: 'https://example.com' } })).status
  ).toBe(403);
  expect((await fetch(`${target}?model=other`, post)).status).toBe(400);
  expect((await fetch(target, { ...post, body: '{}' })).status).toBe(400);
  expect(
    (await fetch(target, { ...post, headers: { origin, authorization: 'Bearer fixture' } })).status
  ).toBe(400);
  expect(run).not.toHaveBeenCalled();

  const controller = new AbortController();
  const stream = await fetch(target, { ...post, signal: controller.signal });
  expect(stream.headers.get('content-type')).toMatch(/^application\/x-ndjson/);
  expect((await fetch(target, post)).status).toBe(429);
  controller.abort();
  await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
});

test('only a validated candidate becomes advice; provider and validator failures retain facts', async () => {
  let outcome: 'valid' | 'invalid' | 'unavailable' | 'disconnect' = 'valid';
  const requests: unknown[] = [];
  const origin = await serve(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (outcome === 'disconnect') {
      request.socket.destroy();
      return;
    }
    if (outcome === 'unavailable') {
      response.writeHead(503).end();
      return;
    }
    const content = JSON.stringify({
      hypotheses: [],
      causation: outcome === 'valid' ? 'not-established' : 'established',
    });
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
  });
  const config = { endpoint: `${origin}/v1/chat/completions`, model: 'fixture-local' };
  const invoke = async () => {
    const events: LessonEvent[] = [];
    await runLiveLesson(config, (event) => events.push(event), new AbortController().signal);
    return events;
  };
  const success = await invoke();
  expect(success.at(-1)).toMatchObject({ type: 'complete', modelCalls: 1, toolCalls: 0 });
  expect(success[2]).toMatchObject({ type: 'returned', upstreamStatus: 200 });
  expect(success.find((event) => event.type === 'requested')).toMatchObject({
    model: config.model,
  });
  expect(requests[0]).toMatchObject({
    model: config.model,
    messages: [{ role: 'system' }, { role: 'user', content: expect.stringContaining('"P005"') }],
  });
  expect(requests[0]).not.toHaveProperty('tools');
  expect(requests[0]).not.toHaveProperty('reasoning_effort');

  outcome = 'invalid';
  const rejected = await invoke();
  expect(rejected.map(({ type }) => type)).toEqual([
    'facts',
    'requested',
    'returned',
    'validated',
    'failed',
  ]);
  expect(rejected[3]).toMatchObject({ passed: false });

  outcome = 'unavailable';
  const failed = await invoke();
  expect(failed.map(({ type }) => type)).toEqual([
    'facts',
    'requested',
    'provider-failed',
    'failed',
  ]);
  expect(failed[2]).toMatchObject({ type: 'provider-failed', upstreamStatus: 503 });

  outcome = 'disconnect';
  const disconnected = await invoke();
  expect(disconnected[2]).toMatchObject({ type: 'provider-failed' });
  expect(disconnected[2]).not.toHaveProperty('upstreamStatus');
  expect(requests).toHaveLength(4);
});

test('the live Inkling request uses a bounded generation budget and no tools', async () => {
  let requestBody: unknown;
  const origin = await serve(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requestBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const content = JSON.stringify({ hypotheses: [], causation: 'not-established' });
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
  });
  const events: LessonEvent[] = [];
  await runLiveLesson(
    { endpoint: `${origin}/v1/chat/completions`, model: 'Inkling-2-Mini-4bit' },
    (event) => events.push(event),
    new AbortController().signal
  );
  expect(requestBody).toMatchObject({
    max_tokens: 1280,
    temperature: 0,
    reasoning_effort: 'none',
    tool_choice: 'none',
    seed: 42,
    messages: [
      { role: 'system', content: expect.stringContaining('Give zero or one hypothesis.') },
      { role: 'user', content: expect.stringContaining('"P005"') },
    ],
  });
  expect(requestBody).not.toHaveProperty('tools');
  expect(events.at(-1)).toMatchObject({ type: 'complete', modelCalls: 1, toolCalls: 0 });
});
