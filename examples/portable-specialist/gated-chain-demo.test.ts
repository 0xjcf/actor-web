// @vitest-environment node
import type { AgentTraceEvent } from '@actor-web/agent';
import { createTerminalTraceReporter } from '@actor-web/agent/terminal';
import { describe, expect, it, vi } from 'vitest';
import { runGatedChainDemo } from './gated-chain-demo.js';

const env = { OPENAI_API_KEY: 'test-key' };
const quote = {
  documentId: 'delivery-policy',
  revision: 1,
  quote: 'Orders ship within two business days.',
};
const explanation = { ...quote, explanation: 'The shipping window is two business days.' };

function chatReply(content: object): Response {
  return Response.json({
    choices: [{ message: { role: 'assistant', content: JSON.stringify(content) } }],
  });
}

function responsesReply(content: object, summary?: string): Response {
  return Response.json({
    output: [
      ...(summary
        ? [
            {
              type: 'reasoning',
              id: 'reasoning-1',
              encrypted_content: 'opaque-provider-state',
              summary: [{ type: 'summary_text', text: summary }],
            },
          ]
        : []),
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(content) }] },
    ],
  });
}

describe('gated-chain live demo', () => {
  it('keeps scripted mode offline, even with credentials configured', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(runGatedChainDemo([], env, { fetch })).resolves.toEqual({
      exitCode: 0,
      reports: [
        { result: { status: 'completed', output: expect.any(Object) }, modelCalls: 2 },
        { result: { status: 'completed', output: expect.any(Object) }, modelCalls: 3 },
        {
          result: { status: 'rejected', stage: 'extract', code: 'taskMismatch' },
          modelCalls: 2,
        },
      ],
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('traces each repair separately and does not start Explain after exhausted repair', async () => {
    const events: AgentTraceEvent[] = [];
    const blocks: string[] = [];
    const render = createTerminalTraceReporter({
      writeLine: (line) => {
        blocks.push(line);
      },
    });
    const onTrace = (event: AgentTraceEvent) => {
      events.push(event);
      return render(event);
    };
    await runGatedChainDemo([], {}, { onTrace });

    const gateEvents = events.filter(
      (event) => event.type === 'run.started' || event.type === 'output.validated'
    );
    expect(
      gateEvents.map((event) =>
        event.type === 'run.started'
          ? event.payload.purpose
          : [event.payload.validator.id, event.payload.outcome]
      )
    ).toEqual([
      'extract-source-quote',
      ['gated-chain.extract', 'passed'],
      'explain-accepted-quote',
      ['gated-chain.explain', 'passed'],
      'extract-source-quote',
      ['gated-chain.extract', 'failed'],
      'repair-extract-source-quote',
      ['gated-chain.extract', 'passed'],
      'explain-accepted-quote',
      ['gated-chain.explain', 'passed'],
      'extract-source-quote',
      ['gated-chain.extract', 'failed'],
      'repair-extract-source-quote',
      ['gated-chain.extract', 'failed'],
    ]);
    const runIds = gateEvents
      .filter((event) => event.type === 'run.started')
      .map((event) => event.runId);
    const [first, firstExplain, repaired, repair, repairedExplain, rejected, rejectedRepair] =
      runIds;
    expect(firstExplain).toBe(first?.replace(/:extract$/, ':explain'));
    expect(repair).toBe(`${repaired}:repair`);
    expect(repairedExplain).toBe(repaired?.replace(/:extract$/, ':explain'));
    expect(rejectedRepair).toBe(`${rejected}:repair`);
    expect(new Set(runIds).size).toBe(7);
    expect(events.some((event) => event.type.startsWith('tool.'))).toBe(false);
    const checks = events
      .filter((event) => event.type === 'output.validated')
      .map((event) => event.payload.checks);
    const extractPrerequisites = [
      'json.parse',
      'schema.match',
      'document.matches-assignment',
      'revision.matches-assignment',
    ].map((id) => ({ id, outcome: 'passed' }));
    const extractPassed = [
      ...extractPrerequisites,
      { id: 'quote.verbatim-in-source', outcome: 'passed' },
    ];
    const extractFailed = [
      ...extractPrerequisites,
      { id: 'quote.verbatim-in-source', outcome: 'failed', code: 'QUOTE_NOT_IN_SOURCE' },
    ];
    const explainPassed = [
      'json.parse',
      'schema.match',
      'document.preserved',
      'revision.preserved',
      'quote.preserved',
    ].map((id) => ({ id, outcome: 'passed' }));
    expect(checks).toEqual([
      extractPassed,
      explainPassed,
      extractFailed,
      extractPassed,
      explainPassed,
      extractFailed,
      extractFailed,
    ]);
    const transcript = blocks.join('\n');
    expect(transcript).toMatch(/MODEL INPUT[\s\S]*FINAL CANDIDATE[\s\S]*VALIDATION · PASSED/);
    expect(transcript).toMatch(
      /Orders ship immediately[\s\S]*VALIDATION · FAILED[\s\S]*taskMismatch/
    );
    expect(transcript).toContain('CHECK PASSED · quote.preserved');
    expect(transcript).toContain('CHECK FAILED · quote.verbatim-in-source · QUOTE_NOT_IN_SOURCE');
  });

  it('can suppress trace capture without changing the demo outcomes', async () => {
    const onTrace = vi.fn();
    const quiet = await runGatedChainDemo(['--no-trace'], {}, { onTrace });
    expect(quiet).toEqual(await runGatedChainDemo([], {}));
    expect(onTrace).not.toHaveBeenCalled();
  });

  it('renders a provider-returned reasoning summary separately and keeps it out of the handoff', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(responsesReply(quote, 'Selected a verbatim quote.'))
      .mockResolvedValueOnce(responsesReply(explanation));
    const writeLine = vi.fn();
    const result = await runGatedChainDemo(
      ['--live', '--reasoning-summary'],
      { ...env, OPENAI_ANALYST_MODEL: 'gpt-5.4' },
      { fetch, onTrace: createTerminalTraceReporter({ writeLine }) }
    );
    expect(result.reports[0]?.result.status).toBe('completed');
    const [url, request] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(JSON.parse(String(request?.body))).toMatchObject({ reasoning: { summary: 'auto' } });
    const nextRequest = fetch.mock.calls[1]?.[1];
    expect(JSON.parse(String(nextRequest?.body)).input).toEqual([
      { role: 'user', content: JSON.stringify(quote) },
    ]);
    const transcript = writeLine.mock.calls.flat().join('\n');
    expect(transcript).toMatch(
      /REASONING SUMMARY · provider-returned[\s\S]*Selected a verbatim quote/
    );
    expect(transcript).not.toMatch(/test-key|opaque-provider-state/);
  });

  it('uses the retail analyst Chat Completions defaults in live mode', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(chatReply(quote))
      .mockResolvedValueOnce(chatReply(explanation));
    await expect(runGatedChainDemo(['--live'], env, { fetch })).resolves.toEqual({
      exitCode: 0,
      reports: [{ result: { status: 'completed', output: explanation }, modelCalls: 2 }],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, request] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(request?.headers).toMatchObject({ authorization: 'Bearer test-key' });
    expect(JSON.parse(String(request?.body))).toMatchObject({
      model: 'gpt-4.1-mini',
      messages: expect.any(Array),
    });
  });

  it.each([
    { args: ['--live'], model: 'gpt-5.3-codex' },
    { args: ['--live', '--responses'], model: 'gpt-5.4' },
  ])(
    'uses Responses for $model and stops after the quote repair fails',
    async ({ args, model }) => {
      const rejected = { ...quote, quote: 'Orders ship immediately.' };
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(responsesReply(rejected))
        .mockResolvedValueOnce(responsesReply(rejected));
      await expect(
        runGatedChainDemo(args, { ...env, OPENAI_ANALYST_MODEL: model }, { fetch })
      ).resolves.toEqual({
        exitCode: 1,
        reports: [
          { result: { status: 'rejected', stage: 'extract', code: 'taskMismatch' }, modelCalls: 2 },
        ],
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      const [url, request] = fetch.mock.calls[0] ?? [];
      expect(url).toBe('https://api.openai.com/v1/responses');
      expect(JSON.parse(String(request?.body))).toMatchObject({ model, input: expect.any(Array) });
    }
  );

  it('does not dispatch a live request without an API key', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(runGatedChainDemo(['--live'], {}, { fetch })).rejects.toThrow(
      'OPENAI_API_KEY is required for --live.'
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('gated-chain local demo', () => {
  it('uses local chat for both steps and traces the configured model even with hosted defaults set', async () => {
    const baseUrl = 'http://127.0.0.1:8000/v1';
    const model = 'local-codex-test';
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(chatReply(quote))
      .mockResolvedValueOnce(chatReply(explanation));
    const events: AgentTraceEvent[] = [];
    const result = await runGatedChainDemo(
      ['--local'],
      {
        ...env,
        OPENAI_ANALYST_MODEL: 'gpt-5.3-codex',
        ACTOR_WEB_LOCAL_BASE_URL: baseUrl,
        ACTOR_WEB_LOCAL_MODEL: model,
      },
      { fetch, onTrace: (event) => void events.push(event) }
    );
    expect(result).toEqual({
      exitCode: 0,
      reports: [{ result: { status: 'completed', output: explanation }, modelCalls: 2 }],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url, request] of fetch.mock.calls) {
      expect(url).toBe(`${baseUrl}/chat/completions`);
      expect(request).toMatchObject({
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
      });
      expect(new Headers(request?.headers).has('authorization')).toBe(false);
      const body = JSON.parse(String(request?.body));
      expect(body).toMatchObject({ model, messages: expect.any(Array) });
      expect(body).not.toHaveProperty('input');
    }
    const requests = events.filter((event) => event.type === 'model.requested');
    expect(requests).toHaveLength(2);
    for (const event of requests) {
      expect(event.payload.model).toMatchObject({
        provider: 'local',
        model,
        settings: { value: { api: 'chat-completions' } },
      });
    }
  });

  it.each(['--live', '--responses', '--reasoning-summary'])(
    'rejects --local with %s',
    async (flag) => {
      const fetch = vi.fn<typeof globalThis.fetch>();
      await expect(runGatedChainDemo(['--local', flag], env, { fetch })).rejects.toThrow(
        '--local cannot be combined'
      );
      expect(fetch).not.toHaveBeenCalled();
    }
  );
});
