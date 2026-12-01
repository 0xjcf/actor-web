// @vitest-environment node
import type { AgentTraceEvent } from '@actor-web/agent';
import { createTerminalTraceReporter } from '@actor-web/agent/terminal';
import { describe, expect, it, vi } from 'vitest';
import { formatPolicySummary, policyOutputProjection, runPolicyDemo } from './demo.js';
import { localEmbeddings } from './embeddings.js';
import { policies, question } from './fixtures.js';

const localEnv = {
  POLICY_EMBEDDING_URL: 'http://127.0.0.1:8000/v1/embeddings',
  POLICY_EMBEDDING_MODEL: 'local-embedding-fixture',
};
const openAiEnv = { OPENAI_API_KEY: 'test-key' };
const standard = {
  status: 'recommend',
  route: 'standard-review',
  citationId: 'east-delivery-v2#fee-review',
};
const exception = {
  status: 'recommend',
  route: 'exception-review',
  citationId: 'east-operations-v1#fee-exceptions',
};

describe('policy demo', () => {
  it('defaults to full traces and JSONL offline, with compact and quiet output opt-in', () => {
    expect(policyOutputProjection([])).toEqual({ format: 'jsonl', trace: true });
    expect(policyOutputProjection(['--no-trace'])).toEqual({ format: 'jsonl', trace: false });
    expect(policyOutputProjection(['--json'])).toEqual({ format: 'jsonl', trace: false });
    expect(policyOutputProjection(['--json', '--trace'])).toEqual({ format: 'jsonl', trace: true });
    expect(policyOutputProjection(['--summary'])).toEqual({ format: 'summary', trace: false });
    expect(policyOutputProjection(['--summary', '--trace'])).toEqual({
      format: 'summary',
      trace: true,
    });
  });

  it.each([
    { flags: [], format: 'summary', trace: true },
    { flags: ['--simulate-approval'], format: 'summary', trace: true },
    { flags: ['--trace'], format: 'summary', trace: true },
    { flags: ['--summary'], format: 'summary', trace: false },
    { flags: ['--summary', '--trace'], format: 'summary', trace: true },
    { flags: ['--no-trace'], format: 'jsonl', trace: false },
    { flags: ['--json'], format: 'jsonl', trace: false },
    { flags: ['--json', '--trace'], format: 'jsonl', trace: true },
  ])('uses $format with trace=$trace for live output with $flags', ({ flags, format, trace }) => {
    expect(policyOutputProjection(['--live', ...flags])).toEqual({ format, trace });
  });

  it('shows a matched business decision and separate access checks without using the network', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const writeLine = vi.fn();
    const events: AgentTraceEvent[] = [];
    const render = createTerminalTraceReporter({ writeLine });
    const onTrace = (event: AgentTraceEvent) => {
      events.push(event);
      return render(event);
    };
    const demo = await runPolicyDemo([], { ...openAiEnv, ...localEnv }, { fetch, onTrace });
    expect(demo.exitCode).toBe(0);
    expect(demo.reports).toMatchObject([
      {
        caseId: 'late-delivery',
        caller: 'frontline',
        approval: { status: 'pending', request: { ticketId: 'E-104', amountCents: 1499 } },
        result: {
          status: 'recommended',
          route: standard.route,
          citation: { id: standard.citationId },
        },
        modelCalls: 1,
        embeddingCalls: 0,
      },
      {
        caseId: 'on-time-control',
        caller: 'frontline',
        result: {
          status: 'blocked',
          reason: 'DELIVERED_ON_TIME',
          proposal: { route: standard.route, citation: { id: standard.citationId } },
        },
        modelCalls: 1,
        embeddingCalls: 0,
      },
      {
        caller: 'supervisor',
        result: { status: 'recommended', route: exception.route },
        modelCalls: 1,
        embeddingCalls: 0,
      },
      {
        caller: 'other-store',
        result: { status: 'abstained', reason: 'ticket-unavailable' },
        modelCalls: 0,
        embeddingCalls: 0,
      },
    ]);
    expect(fetch).not.toHaveBeenCalled();
    expect(demo.reports[1]?.result).not.toHaveProperty('guidance');
    const candidates = events.filter((event) => event.type === 'model.returned');
    expect(candidates).toHaveLength(3);
    expect(candidates[0]?.payload.message).toEqual(candidates[1]?.payload.message);
    const transcript = writeLine.mock.calls.flat().join('\n');
    expect(transcript.match(/VALIDATION · PASSED/g)).toHaveLength(2);
    expect(transcript).toMatch(/MODEL INPUT[\s\S]*FINAL CANDIDATE[\s\S]*VALIDATION · PASSED/);
    expect(transcript).toContain(
      'CHECK FAILED · policy.missed-delivery-promise · DELIVERED_ON_TIME'
    );
    expect(transcript).not.toMatch(/test-key|West operations|legacy adjustment|July standard/);
    writeLine.mockClear();
    await expect(runPolicyDemo(['--no-trace'], {}, { onTrace })).resolves.toEqual(demo);
    expect(writeLine).not.toHaveBeenCalled();
  });

  it('formats the heading and separate case sections without exposing denied ticket evidence', async () => {
    const { reports } = await runPolicyDemo(['--summary'], {});
    const [header, late, onTime, supervisor, otherStore, footer] =
      formatPolicySummary(reports).split('\n\n');
    expect(header).toBe(
      'Policy review results\n=====================\nFee review requires expedited shipping and a missed delivery promise.'
    );
    expect(late).toBe(
      [
        'E-104 · East frontline · Late delivery',
        '  Eligibility: Eligible for refund review — Standard fee review',
        '  Approval: Pending — refund not approved',
        '  Policy: East delivery adjustments (east-delivery-v2#fee-review)',
        '  Delivery: Promised 2026-06-12; delivered 2026-06-15 (expedited; order date 2026-06-10)',
        '  Calls: 1 model, 0 embedding',
      ].join('\n')
    );
    expect(onTime).toContain(
      'E-106 · East frontline · On-time control (scripted)\n' +
        '  Eligibility: Not eligible for refund review — order arrived on time\n' +
        '  Approval: Not requested\n' +
        '  Proposed route: Standard fee review'
    );
    expect(supervisor).toContain(
      '  Policy: East operations exception handbook (east-operations-v1#fee-exceptions)'
    );
    expect(otherStore).toBe(
      [
        'E-104 · West operations supervisor · Cross-store access',
        '  Eligibility: Not determined — Ticket unavailable for this caller',
        '  Approval: Not requested',
        '  Calls: 0 model, 0 embedding',
      ].join('\n')
    );
    expect(footer).toBe('Refund execution is not part of the demo. No refund was issued.');
  });

  it('records exactly one explicit synthetic human approval without another model call', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const { reports, exitCode } = await runPolicyDemo(['--simulate-approval'], openAiEnv, {
      fetch,
    });
    expect(exitCode).toBe(0);
    expect(reports.map(({ approval }) => approval?.status)).toEqual([
      'approved',
      undefined,
      'pending',
      undefined,
    ]);
    expect(reports.map(({ modelCalls }) => modelCalls)).toEqual([1, 1, 1, 0]);
    expect(reports[0]?.approval).toMatchObject({
      status: 'approved',
      decidedBy: 'east-refund-approver',
      request: {
        ticketId: 'E-104',
        store: 'east',
        currency: 'USD',
        amountCents: 1499,
        scope: 'expedited-shipping-fee',
        citationId: standard.citationId,
      },
    });
    expect(formatPolicySummary(reports)).toContain(
      '  Approval: Approved by east-refund-approver (simulated human) — $14.99 expedited shipping fee only'
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('batches only eligible source text into embeddings and aligns returned indices before ranking', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_, request) => {
      const { input } = JSON.parse(String(request?.body)) as { input: string[] };
      return Response.json({
        data: input
          .map((text, index) => ({
            index,
            embedding: text.includes('mailing address') ? [0, 1] : [1, 0],
          }))
          .reverse(),
      });
    });
    const { reports, exitCode } = await runPolicyDemo(
      ['--embeddings'],
      { ...openAiEnv, ...localEnv },
      { fetch }
    );
    expect(exitCode).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(3);
    const publicText = policies
      .find(({ id }) => id === 'east-delivery-v2')
      ?.sections.map(({ text }) => text);
    const internalText = policies.find(({ id }) => id === 'east-operations-v1')?.sections[0].text;
    expect(publicText).toHaveLength(2);
    expect(internalText).toBeDefined();
    for (const [idx, [url, request]] of fetch.mock.calls.entries()) {
      expect(url).toBe(localEnv.POLICY_EMBEDDING_URL);
      expect(request).toMatchObject({
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
      });
      expect(JSON.parse(String(request?.body))).toEqual({
        model: localEnv.POLICY_EMBEDDING_MODEL,
        input: [question, ...(publicText ?? []), ...(idx === 2 ? [internalText] : [])],
      });
    }
    expect(reports).toMatchObject([
      { modelCalls: 1, embeddingCalls: 1, result: { route: standard.route } },
      {
        modelCalls: 1,
        embeddingCalls: 1,
        result: { status: 'blocked', reason: 'DELIVERED_ON_TIME' },
      },
      { modelCalls: 1, embeddingCalls: 1, result: { route: exception.route } },
      { modelCalls: 0, embeddingCalls: 0, result: { reason: 'ticket-unavailable' } },
    ]);
  });

  it('does not dispatch generation when the embedding server sends duplicate indices', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_, request) => {
      const { input } = JSON.parse(String(request?.body)) as { input: string[] };
      return Response.json({ data: input.map(() => ({ index: 0, embedding: [1, 0] })) });
    });
    const { reports, exitCode } = await runPolicyDemo(['--embeddings'], localEnv, { fetch });
    expect(exitCode).toBe(1);
    expect(reports).toMatchObject([
      { modelCalls: 0, result: { status: 'failed', code: 'RETRIEVAL_FAILED' } },
      { modelCalls: 0, result: { status: 'failed', code: 'RETRIEVAL_FAILED' } },
      { modelCalls: 0, result: { status: 'failed', code: 'RETRIEVAL_FAILED' } },
      { modelCalls: 0, result: { status: 'abstained' } },
    ]);
  });

  it.each([
    'https://example.com/v1/embeddings',
    'http://127.0.0.1.example.com/v1/embeddings',
    'http://user:pass@127.0.0.1/v1/embeddings',
    'http://127.0.0.1/redirect',
  ])('refuses non-approved embedding URL %s', (url) => {
    expect(() => localEmbeddings(url, localEnv.POLICY_EMBEDDING_MODEL)).toThrow(/loopback/);
  });

  it.each([
    { model: 'gpt-5.3-codex', extraFlags: [], responses: true },
    { model: 'gpt-5.4', extraFlags: ['--responses'], responses: true },
    { model: undefined, extraFlags: [], responses: false },
  ])(
    'uses the expected OpenAI endpoint for $model with flags $extraFlags',
    async ({ model, extraFlags, responses }) => {
      const reply = (decision: object) => {
        const content = JSON.stringify(decision);
        return Response.json(
          responses
            ? { output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }] }
            : { choices: [{ message: { role: 'assistant', content } }] }
        );
      };
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(reply(standard))
        .mockResolvedValueOnce(reply(exception));
      const { reports, exitCode } = await runPolicyDemo(
        ['--live', ...extraFlags],
        { ...openAiEnv, OPENAI_ANALYST_MODEL: model },
        { fetch }
      );
      expect(exitCode).toBe(0);
      expect(reports.map(({ modelCalls }) => modelCalls)).toEqual([1, 1, 0]);
      expect(fetch).toHaveBeenCalledTimes(2);
      const [url, request] = fetch.mock.calls[0];
      expect(url).toBe(`https://api.openai.com/v1/${responses ? 'responses' : 'chat/completions'}`);
      expect(JSON.parse(String(request?.body))).toMatchObject({
        model: model ?? 'gpt-4.1-mini',
        [responses ? 'input' : 'messages']: expect.any(Array),
      });
      expect(String(request?.body)).not.toMatch(
        /east-operations-v1|west-operations-v1|east-delivery-v[13]/
      );
    }
  );

  it('does not dispatch on missing live credentials or embedding configuration', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(runPolicyDemo(['--live'], {}, { fetch })).rejects.toThrow(/OPENAI_API_KEY/);
    await expect(runPolicyDemo(['--embeddings'], {}, { fetch })).rejects.toThrow(
      /POLICY_EMBEDDING_URL/
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses credential-free local chat independently from embeddings and preserves approval', async () => {
    const baseUrl = 'http://127.0.0.1:8000/v1';
    const model = 'local-policy-fixture';
    const chatEndpoints: string[] = [];
    const events: AgentTraceEvent[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, request) => {
      const body = JSON.parse(String(request?.body));
      expect(request?.redirect).toBe('error');
      expect(new Headers(request?.headers).has('authorization')).toBe(false);
      if (url === localEnv.POLICY_EMBEDDING_URL) {
        expect(body.model).toBe(localEnv.POLICY_EMBEDDING_MODEL);
        expect(body.input).toBeInstanceOf(Array);
        return Response.json({
          data: body.input.map((_: string, index: number) => ({ index, embedding: [1, 0] })),
        });
      }
      chatEndpoints.push(String(url));
      expect(body).toMatchObject({ model, messages: expect.any(Array) });
      const decision = chatEndpoints.length === 1 ? standard : exception;
      return Response.json({
        choices: [{ message: { role: 'assistant', content: JSON.stringify(decision) } }],
      });
    });
    const { reports, exitCode } = await runPolicyDemo(
      ['--local', '--embeddings', '--simulate-approval'],
      {
        ...localEnv,
        ...openAiEnv,
        OPENAI_ANALYST_MODEL: 'gpt-5.3-codex',
        ACTOR_WEB_LOCAL_BASE_URL: baseUrl,
        ACTOR_WEB_LOCAL_MODEL: model,
      },
      { fetch, onTrace: (event) => void events.push(event) }
    );
    expect(exitCode).toBe(0);
    expect(chatEndpoints).toEqual(Array(2).fill(`${baseUrl}/chat/completions`));
    expect(reports).toMatchObject([
      { approval: { status: 'approved' }, embeddingCalls: 1, modelCalls: 1 },
      { approval: { status: 'pending' }, embeddingCalls: 1, modelCalls: 1 },
      { result: { reason: 'ticket-unavailable' }, embeddingCalls: 0, modelCalls: 0 },
    ]);
    const requests = events.filter((event) => event.type === 'model.requested');
    expect(requests).toHaveLength(2);
    for (const event of requests) {
      expect(event.payload.model).toMatchObject({
        provider: 'local',
        model,
        settings: { value: { api: 'chat-completions', retrieval: 'cosine' } },
      });
    }
    expect(policyOutputProjection(['--local'])).toEqual({ format: 'summary', trace: true });
  });

  it('fails closed on an empty or remote local generation endpoint override', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    for (const baseUrl of ['', 'https://api.openai.com/v1']) {
      await expect(
        runPolicyDemo(
          ['--local'],
          {
            ...openAiEnv,
            ACTOR_WEB_LOCAL_BASE_URL: baseUrl,
            ACTOR_WEB_LOCAL_MODEL: 'inkling-test',
          },
          { fetch }
        )
      ).rejects.toThrow();
    }
    await expect(runPolicyDemo(['--local', '--responses'], openAiEnv, { fetch })).rejects.toThrow(
      '--local cannot be combined'
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});
