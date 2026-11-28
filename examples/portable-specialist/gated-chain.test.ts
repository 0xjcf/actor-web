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
  ])('never calls the second prompt after %s', async (_label, candidate, code) => {
    const provider = vi.fn<ActorAgentLlmProvider>().mockReturnValueOnce(reply(candidate));

    await expect(
      runGatedPromptChain(task, { provider, signal: new AbortController().signal })
    ).resolves.toEqual({ status: 'rejected', stage: 'extract', code });
    expect(provider).toHaveBeenCalledTimes(1);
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
    const provider = vi.fn<ActorAgentLlmProvider>().mockReturnValueOnce(reply(candidate));
    const events: AgentTraceEvent[] = [];
    const result = await runGatedPromptChain(task, {
      provider,
      signal: new AbortController().signal,
      trace: {
        model: {
          provider: 'scripted',
          model: 'fixture',
          settings: { status: 'omitted', reason: 'unavailable' },
        },
        onEvent(event) {
          events.push(event);
        },
      },
    });
    expect(result).toMatchObject({ status: 'rejected', stage: 'extract' });
    const gate = events.find((event) => event.type === 'output.validated');
    expect(
      gate?.payload.checks?.filter(({ outcome }) => outcome === 'failed').map(({ id }) => id)
    ).toEqual([failure]);
    expect(gate?.payload.checks?.filter(({ outcome }) => outcome === 'skipped')).toEqual(
      skipped.map((id) => ({ id, outcome: 'skipped', code: 'PREREQUISITE_FAILED' }))
    );
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('checks against the original assignment even if the caller changes it during generation', async () => {
    const assignment = { ...task };
    const provider = vi.fn<ActorAgentLlmProvider>().mockImplementationOnce(() => {
      assignment.revision++;
      assignment.source = 'Ships immediately.';
      return reply(
        JSON.stringify({ ...quote, revision: assignment.revision, quote: assignment.source })
      );
    });

    await expect(
      runGatedPromptChain(assignment, { provider, signal: new AbortController().signal })
    ).resolves.toEqual({ status: 'rejected', stage: 'extract', code: 'taskMismatch' });
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a missing explanation', quote, 'schemaMismatch'],
    [
      'a substituted quote',
      { ...explanation, quote: 'Some items ship separately.' },
      'taskMismatch',
    ],
    ['an altered revision', { ...explanation, revision: 2 }, 'taskMismatch'],
  ])('rejects %s in the final output', async (_label, candidate, code) => {
    const provider = vi
      .fn<ActorAgentLlmProvider>()
      .mockReturnValueOnce(reply(JSON.stringify(quote)))
      .mockReturnValueOnce(reply(JSON.stringify(candidate)));

    await expect(
      runGatedPromptChain(task, { provider, signal: new AbortController().signal })
    ).resolves.toEqual({ status: 'rejected', stage: 'explain', code });
    expect(provider).toHaveBeenCalledTimes(2);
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
          model: {
            provider: 'scripted',
            model: 'fixture',
            settings: { status: 'omitted', reason: 'unavailable' },
          },
          onEvent: onTrace,
        },
      })
    ).resolves.toEqual({ status: 'failed', stage: 'extract', code: 'RUN_ABORTED' });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(onTrace.mock.calls.map(([event]) => event.type)).toContain('run.completed');
    expect(onTrace.mock.calls.map(([event]) => event.type)).not.toContain('output.validated');
  });
});
