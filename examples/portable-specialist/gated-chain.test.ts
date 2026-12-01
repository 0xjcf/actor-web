// @vitest-environment node
import type { ActorAgentLlmProvider, AgentTraceEvent } from '@actor-web/agent';
import { describe, expect, it, vi } from 'vitest';
import { runGatedPromptChain } from './gated-chain.js';

const task = {
  documentId: 'delivery-policy',
  revision: 3,
  source: 'Orders ship within two business days. Some items ship separately.',
};
const quote = {
  documentId: task.documentId,
  revision: task.revision,
  quote: 'Orders ship within two business days.',
};
const explanation = { ...quote, explanation: 'The stated shipping window is two business days.' };
const traceModel = {
  provider: 'scripted',
  model: 'fixture',
  settings: { status: 'omitted', reason: 'unavailable' },
} as const;

function reply(content: string) {
  return { ok: true, value: { message: { role: 'assistant', content } } } as const;
}

describe('structured prompt-chain gate', () => {
  it('starts a fresh explanation session with only the parsed quote', async () => {
    const provider = vi
      .fn<ActorAgentLlmProvider>()
      .mockReturnValueOnce(reply(`\n  ${JSON.stringify(quote)}\n`))
      .mockReturnValueOnce(reply(JSON.stringify(explanation)));

    await expect(
      runGatedPromptChain(task, { provider, signal: new AbortController().signal })
    ).resolves.toEqual({ status: 'completed', output: explanation });
    expect(provider).toHaveBeenCalledTimes(2);
    expect(provider.mock.calls[0]?.[0]).toMatchObject({
      system: expect.stringContaining('Extract one verbatim quote'),
      messages: [{ role: 'user', content: JSON.stringify(task) }],
      tools: [],
    });
    expect(provider.mock.calls[1]?.[0]).toMatchObject({
      system: expect.stringContaining('Briefly explain the accepted quote'),
      messages: [{ role: 'user', content: JSON.stringify(quote) }],
      tools: [],
    });
  });

  it.each([
    ['invalid JSON', 'not JSON', 'invalidJson'],
    ['the wrong shape', JSON.stringify({ ...quote, quote: 42 }), 'schemaMismatch'],
    ['an extra field', JSON.stringify({ ...quote, accepted: true }), 'schemaMismatch'],
    [
      'an invented quote',
      JSON.stringify({ ...quote, quote: 'Ships immediately.' }),
      'taskMismatch',
    ],
    ['the wrong document', JSON.stringify({ ...quote, documentId: 'other' }), 'taskMismatch'],
    ['a stale revision', JSON.stringify({ ...quote, revision: 2 }), 'taskMismatch'],
  ])(
    'never calls Explain when extraction still has %s after repair',
    async (_label, candidate, code) => {
      const provider = vi
        .fn<ActorAgentLlmProvider>()
        .mockReturnValueOnce(reply(candidate))
        .mockReturnValueOnce(reply(candidate));

      await expect(
        runGatedPromptChain(task, { provider, signal: new AbortController().signal })
      ).resolves.toEqual({ status: 'rejected', stage: 'extract', code });
      expect(provider).toHaveBeenCalledTimes(2);
    }
  );

  it.each([
    {
      candidate: 'not JSON',
      diagnostic: {
        code: 'invalidJson',
        message: 'Agent output is not valid JSON',
        check: { id: 'json.parse', code: 'INVALID_JSON' },
      },
    },
    {
      candidate: JSON.stringify({ ...quote, quote: 42 }),
      diagnostic: {
        code: 'schemaMismatch',
        message: 'Agent output does not match the schema',
        check: { id: 'schema.match', code: 'SCHEMA_MISMATCH' },
      },
    },
    {
      candidate: JSON.stringify({ ...quote, quote: 'Ships immediately.' }),
      diagnostic: {
        code: 'taskMismatch',
        message: 'The quote must occur in the supplied source.',
        check: { id: 'quote.verbatim-in-source', code: 'QUOTE_NOT_IN_SOURCE' },
      },
    },
  ])(
    'repairs extraction after $diagnostic.check.id without tracing',
    async ({ candidate, diagnostic }) => {
      const provider = vi
        .fn<ActorAgentLlmProvider>()
        .mockReturnValueOnce(reply(candidate))
        .mockReturnValueOnce(reply(JSON.stringify(quote)))
        .mockReturnValueOnce(reply(JSON.stringify(explanation)));

      await expect(
        runGatedPromptChain(task, { provider, signal: new AbortController().signal })
      ).resolves.toEqual({ status: 'completed', output: explanation });
      expect(provider).toHaveBeenCalledTimes(3);
      expect(provider.mock.calls[1]?.[0]).toMatchObject({
        system: expect.stringContaining('Correct the rejected candidate'),
        messages: [{ role: 'user', content: JSON.stringify({ task, candidate, diagnostic }) }],
        tools: [],
      });
      expect(provider.mock.calls[2]?.[0]).toMatchObject({
        system: expect.stringContaining('Briefly explain the accepted quote'),
        messages: [{ role: 'user', content: JSON.stringify(quote) }],
        tools: [],
      });
    }
  );

  it('reports a runner failure during repair without attempting another call', async () => {
    const provider = vi
      .fn<ActorAgentLlmProvider>()
      .mockReturnValueOnce(reply('not JSON'))
      .mockReturnValueOnce({
        ok: false,
        error: { code: 'LLM_PROVIDER_UNAVAILABLE', message: 'Scripted provider unavailable.' },
      });

    await expect(
      runGatedPromptChain(task, { provider, signal: new AbortController().signal })
    ).resolves.toEqual({ status: 'failed', stage: 'extract', code: 'LLM_PROVIDER_UNAVAILABLE' });
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      candidate: 'not JSON',
      failure: 'json.parse',
      skipped: [
        'schema.match',
        'document.matches-assignment',
        'revision.matches-assignment',
        'quote.verbatim-in-source',
      ],
    },
    {
      candidate: JSON.stringify({ ...quote, quote: 42 }),
      failure: 'schema.match',
      skipped: [
        'document.matches-assignment',
        'revision.matches-assignment',
        'quote.verbatim-in-source',
      ],
    },
    {
      candidate: JSON.stringify({ ...quote, revision: 2 }),
      failure: 'revision.matches-assignment',
      skipped: ['quote.verbatim-in-source'],
    },
  ])('logs checks skipped after $failure', async ({ candidate, failure, skipped }) => {
    const provider = vi
      .fn<ActorAgentLlmProvider>()
      .mockReturnValueOnce(reply(candidate))
      .mockReturnValueOnce(reply(candidate));
    const events: AgentTraceEvent[] = [];
    const result = await runGatedPromptChain(task, {
      provider,
      signal: new AbortController().signal,
      trace: {
        model: traceModel,
        onEvent(event) {
          events.push(event);
        },
      },
    });
    expect(result).toMatchObject({ status: 'rejected', stage: 'extract' });
    const gates = events.filter((event) => event.type === 'output.validated');
    expect(gates).toHaveLength(2);
    expect(gates[0]?.evidence?.sessionId).not.toBe(gates[1]?.evidence?.sessionId);
    for (const gate of gates) {
      expect(gate.evidence?.sessionId).toEqual(expect.any(String));
      expect(gate.payload.validator).toEqual({ id: 'gated-chain.extract', revision: '1' });
      expect(
        gate.payload.checks?.filter(({ outcome }) => outcome === 'failed').map(({ id }) => id)
      ).toEqual([failure]);
      expect(gate.payload.checks?.filter(({ outcome }) => outcome === 'skipped')).toEqual(
        skipped.map((id) => ({ id, outcome: 'skipped', code: 'PREREQUISITE_FAILED' }))
      );
    }
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('checks against the original assignment even if the caller changes it during generation', async () => {
    const assignment = { ...task };
    const changed = reply(JSON.stringify({ ...quote, revision: 4, quote: 'Ships immediately.' }));
    const provider = vi
      .fn<ActorAgentLlmProvider>()
      .mockImplementationOnce(() => {
        assignment.revision++;
        assignment.source = 'Ships immediately.';
        return changed;
      })
      .mockReturnValueOnce(changed);

    await expect(
      runGatedPromptChain(assignment, { provider, signal: new AbortController().signal })
    ).resolves.toEqual({ status: 'rejected', stage: 'extract', code: 'taskMismatch' });
    expect(provider).toHaveBeenCalledTimes(2);
    expect(JSON.parse(provider.mock.calls[1]?.[0].messages[0]?.content ?? '')).toMatchObject({
      task,
    });
  });

  it.each([
    ['a missing explanation', quote, 'schemaMismatch'],
    [
      'a substituted quote',
      { ...explanation, quote: 'Some items ship separately.' },
      'taskMismatch',
    ],
    ['an altered revision', { ...explanation, revision: 2 }, 'taskMismatch'],
  ])('rejects %s if still present after Explain repair', async (_label, candidate, code) => {
    const provider = vi
      .fn<ActorAgentLlmProvider>()
      .mockReturnValueOnce(reply(JSON.stringify(quote)))
      .mockReturnValueOnce(reply(JSON.stringify(candidate)))
      .mockReturnValueOnce(reply(JSON.stringify(candidate)));

    await expect(
      runGatedPromptChain(task, { provider, signal: new AbortController().signal })
    ).resolves.toEqual({ status: 'rejected', stage: 'explain', code });
    expect(provider).toHaveBeenCalledTimes(3);
  });

  it('repairs Explain against the accepted quote without forwarding the source', async () => {
    const candidate = JSON.stringify({ ...explanation, quote: 'Some items ship separately.' });
    const provider = vi
      .fn<ActorAgentLlmProvider>()
      .mockReturnValueOnce(reply(JSON.stringify(quote)))
      .mockReturnValueOnce(reply(candidate))
      .mockReturnValueOnce(reply(JSON.stringify(explanation)));

    await expect(
      runGatedPromptChain(task, { provider, signal: new AbortController().signal })
    ).resolves.toEqual({ status: 'completed', output: explanation });
    expect(provider).toHaveBeenCalledTimes(3);
    expect(provider.mock.calls[2]?.[0]).toMatchObject({
      system: expect.stringContaining('Correct the rejected candidate'),
      messages: [
        {
          role: 'user',
          content: JSON.stringify({
            task: quote,
            candidate,
            diagnostic: {
              code: 'taskMismatch',
              message: 'Accepted quote changed.',
              check: { id: 'quote.preserved', code: 'QUOTE_CHANGED' },
            },
          }),
        },
      ],
      tools: [],
    });
  });

  it('does not repair Explain after Extract spent the only retry', async () => {
    const provider = vi
      .fn<ActorAgentLlmProvider>()
      .mockReturnValueOnce(reply('not JSON'))
      .mockReturnValueOnce(reply(JSON.stringify(quote)))
      .mockReturnValueOnce(reply(JSON.stringify({ ...explanation, revision: 2 })));

    await expect(
      runGatedPromptChain(task, { provider, signal: new AbortController().signal })
    ).resolves.toEqual({ status: 'rejected', stage: 'explain', code: 'taskMismatch' });
    expect(provider).toHaveBeenCalledTimes(3);
  });

  it('distinguishes provider failure from output rejection', async () => {
    const provider = vi.fn<ActorAgentLlmProvider>().mockReturnValueOnce({
      ok: false,
      error: { code: 'LLM_PROVIDER_UNAVAILABLE', message: 'Scripted provider unavailable.' },
    });

    await expect(
      runGatedPromptChain(task, { provider, signal: new AbortController().signal })
    ).resolves.toEqual({ status: 'failed', stage: 'extract', code: 'LLM_PROVIDER_UNAVAILABLE' });
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('does not call the provider when the chain is already cancelled', async () => {
    const provider = vi.fn<ActorAgentLlmProvider>();

    await expect(
      runGatedPromptChain(task, { provider, signal: AbortSignal.abort() })
    ).resolves.toEqual({ status: 'failed', stage: 'extract', code: 'RUN_ABORTED' });
    expect(provider).not.toHaveBeenCalled();
  });

  it('does not advance if cancelled after raw completion but before the gate', async () => {
    const controller = new AbortController();
    const provider = vi
      .fn<ActorAgentLlmProvider>()
      .mockReturnValueOnce(reply(JSON.stringify(quote)));
    const onTrace = vi.fn((event: AgentTraceEvent) => {
      if (event.type === 'run.completed') controller.abort('cancel after raw completion');
    });

    await expect(
      runGatedPromptChain(task, {
        provider,
        signal: controller.signal,
        trace: {
          model: traceModel,
          onEvent: onTrace,
        },
      })
    ).resolves.toEqual({ status: 'failed', stage: 'extract', code: 'RUN_ABORTED' });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(onTrace.mock.calls.map(([event]) => event.type)).toContain('run.completed');
    expect(onTrace.mock.calls.map(([event]) => event.type)).not.toContain('output.validated');
  });

  it('does not start repair if cancelled at the failed gate', async () => {
    const controller = new AbortController();
    const provider = vi.fn<ActorAgentLlmProvider>().mockReturnValueOnce(reply('not JSON'));

    await expect(
      runGatedPromptChain(task, {
        provider,
        signal: controller.signal,
        trace: {
          model: traceModel,
          onEvent(event) {
            if (event.type === 'output.validated') controller.abort();
          },
        },
      })
    ).resolves.toEqual({ status: 'failed', stage: 'extract', code: 'RUN_ABORTED' });
    expect(provider).toHaveBeenCalledTimes(1);
  });
});
