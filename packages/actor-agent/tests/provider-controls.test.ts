import { describe, expect, it, vi } from 'vitest';
import { createLlmProvider, type LlmProviderOptions } from '../src/index.js';

describe('provider parallel tool control', () => {
  for (const endpoint of [
    'https://example.invalid/v1/chat/completions',
    'https://example.invalid/v1/responses',
  ]) {
    for (const parallelToolCalls of [undefined, false, true]) {
      it(`${endpoint} preserves ${String(parallelToolCalls)}`, async () => {
        const fetch = vi.fn<typeof globalThis.fetch>(
          async () =>
            new Response(
              JSON.stringify({
                choices: [{ message: { role: 'assistant', content: 'done' } }],
                output: [
                  {
                    type: 'message',
                    role: 'assistant',
                    content: [{ type: 'output_text', text: 'done' }],
                  },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            )
        );
        const provider = createLlmProvider({
          endpoint,
          model: 'test',
          fetch,
          ...(parallelToolCalls === undefined ? {} : { parallelToolCalls }),
        });
        const result = await provider(
          {
            messages: [{ role: 'user', content: 'Read.' }],
            tools: ['read'],
            toolDefinitions: [{ name: 'read', inputSchema: { type: 'object' } }],
          },
          { actorId: 'test', nodeAddress: 'local', signal: new AbortController().signal }
        );
        expect(result.ok).toBe(true);
        const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
        if (parallelToolCalls === undefined) expect(body).not.toHaveProperty('parallel_tool_calls');
        else expect(body.parallel_tool_calls).toBe(parallelToolCalls);
        expect(body).not.toHaveProperty('temperature');
        expect(body).not.toHaveProperty('max_completion_tokens');
        expect(body).not.toHaveProperty('max_output_tokens');
        if (parallelToolCalls === undefined) {
          expect(provider.modelMetadata).toEqual({
            provider: 'openai-compatible',
            model: 'test',
            settings: { status: 'omitted', reason: 'unavailable' },
          });
        }
      });
    }
  }
});

describe('provider generation options and metadata', () => {
  it.each([
    ['/v1/chat/completions', 'max_completion_tokens'],
    ['/v1/responses', 'max_output_tokens'],
  ])(
    'uses the token field for %s and snapshots only configured model settings',
    async (path, key) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json({
          choices: [{ message: { role: 'assistant', content: 'done' } }],
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'done' }] }],
        })
      );
      const endpoint = `https://example.invalid${path}?routing=private`;
      const options = {
        endpoint,
        model: 'original-model',
        providerName: 'configured-adapter',
        headers: { 'x-fixture': 'private' },
        credentials: 'omit',
        temperature: 0,
        maxOutputTokens: 250,
        parallelToolCalls: false,
        ...(path.endsWith('/responses') ? { reasoningSummary: 'concise' } : {}),
        fetch,
      } satisfies LlmProviderOptions;
      const provider = createLlmProvider(options);
      const expectedSettings = {
        temperature: 0,
        [key]: 250,
        parallelToolCalls: false,
        ...(options.reasoningSummary && { reasoningSummary: 'concise' }),
      };
      expect(provider.modelMetadata).toEqual({
        provider: 'configured-adapter',
        model: 'original-model',
        settings: { status: 'captured', value: expectedSettings },
      });
      expect(Reflect.set(provider, 'modelMetadata', {})).toBe(false);
      const { settings } = provider.modelMetadata;
      if (settings.status !== 'captured') throw new Error('Expected model settings.');
      expect(Reflect.set(settings.value, key, 1)).toBe(false);
      Object.assign(options, { endpoint: 'https://example.invalid/changed', model: 'changed' });
      Object.assign(options, { temperature: 0.5, maxOutputTokens: 10, parallelToolCalls: true });

      await expect(
        provider(
          { messages: [{ role: 'user', content: 'read' }], tools: [] },
          { actorId: 'test', nodeAddress: 'local', signal: new AbortController().signal }
        )
      ).resolves.toMatchObject({ ok: true });
      expect(fetch.mock.calls[0]?.[0]).toBe(endpoint);
      const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
      expect(body).toMatchObject({ model: 'original-model', temperature: 0, [key]: 250 });
      expect(body).not.toHaveProperty(
        key === 'max_output_tokens' ? 'max_completion_tokens' : 'max_output_tokens'
      );
      // This option is transmitted only on a turn with effective tool declarations.
      expect(body).not.toHaveProperty('parallel_tool_calls');
    }
  );

  it.each([
    [{ temperature: Number.NaN }, 'temperature'],
    [{ temperature: Number.POSITIVE_INFINITY }, 'temperature'],
    [{ maxOutputTokens: 0 }, 'maxOutputTokens'],
    [{ maxOutputTokens: 1.5 }, 'maxOutputTokens'],
    [{ maxOutputTokens: Number.MAX_SAFE_INTEGER + 1 }, 'maxOutputTokens'],
    [{ providerName: ' ' }, 'providerName'],
  ])('rejects invalid config %j before calling fetch', (options, error) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    expect(() =>
      createLlmProvider({ endpoint: 'https://example.invalid', model: 'test', fetch, ...options })
    ).toThrow(error);
    expect(fetch).not.toHaveBeenCalled();
  });
});
