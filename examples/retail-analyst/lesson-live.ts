import { AgentRunnerError, createLlmProvider } from '@actor-web/agent';
import { resolveLocalGeneration } from '../local-generation/index.js';
import { ANALYST_STREAM_MAX_BYTES, type LessonEvent } from './lesson-events.js';
import { runLesson } from './lesson-run.js';

const LIVE_TRANSPORT_TIMEOUT_MS = 75_000;
const INKLING_GENERATION = {
  max_tokens: 1280,
  temperature: 0,
  reasoning_effort: 'none',
  tool_choice: 'none',
  seed: 42,
} as const;

export type LocalAnalystConfig = {
  readonly endpoint: string;
  readonly model: string;
  readonly apiKey?: string;
};

export async function runLiveLesson(
  { endpoint, model, apiKey }: LocalAnalystConfig,
  observe: (event: LessonEvent) => void,
  signal: AbortSignal
) {
  const target = resolveLocalGeneration({
    ACTOR_WEB_LOCAL_BASE_URL: endpoint,
    ACTOR_WEB_LOCAL_MODEL: model,
  });
  // Other Chat Completions providers may not accept Inkling's reasoning option.
  const generation = /(?:^|\/)inkling-2(?:-|$)/i.test(target.model)
    ? INKLING_GENERATION
    : undefined;
  // The analyst allows one provider call, so this status belongs to its only receipt.
  let upstreamStatus: number | undefined;
  const provider = createLlmProvider({
    ...target,
    ...(apiKey ? { headers: { authorization: `Bearer ${apiKey}` } } : {}),
    timeoutMs: LIVE_TRANSPORT_TIMEOUT_MS,
    credentials: 'omit',
    parallelToolCalls: false,
    fetch: async (url, init) => {
      // Keep 3xx status available for diagnosis without following its Location.
      const request: RequestInit = { ...init, redirect: 'manual' };
      if (generation) {
        if (typeof init?.body !== 'string') throw new Error('Expected a Chat Completions body.');
        request.body = JSON.stringify({ ...JSON.parse(init.body), ...generation });
      }
      const response = await fetch(url, request);
      upstreamStatus = response.status;
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        return response;
      }
      if (!response.body) return response;
      let bytes = 0;
      const capped = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            bytes += chunk.byteLength;
            if (bytes > ANALYST_STREAM_MAX_BYTES) throw new Error('Provider response too large.');
            controller.enqueue(chunk);
          },
        })
      );
      return new Response(capped, { status: response.status, headers: response.headers });
    },
  });
  try {
    await runLesson(
      {
        provider,
        // Let the adapter expire first so the timeline keeps its model.failed receipt.
        providerTimeoutMs: LIVE_TRANSPORT_TIMEOUT_MS + 2000,
        briefAdvisory: generation !== undefined,
        model: {
          provider: 'loopback Chat Completions',
          model: target.model,
          settings: {
            status: 'captured',
            value: { timeoutMs: LIVE_TRANSPORT_TIMEOUT_MS, ...generation },
          },
        },
      },
      (event) => {
        if (
          upstreamStatus !== undefined &&
          (event.type === 'returned' || event.type === 'provider-failed')
        ) {
          observe({ ...event, upstreamStatus });
        } else {
          observe(event);
        }
      },
      signal
    );
  } catch (error) {
    if (signal.aborted) return;
    const code = error instanceof AgentRunnerError ? error.code : '';
    const message =
      upstreamStatus === 401 || upstreamStatus === 403
        ? 'The local provider denied access. Check ACTOR_WEB_LOCAL_API_KEY in the gallery server environment.'
        : code.includes('TIMEOUT')
          ? `The local model timed out after ${LIVE_TRANSPORT_TIMEOUT_MS / 1000} seconds. No advice was accepted.`
          : code === 'LLM_PROVIDER_INVALID_RESPONSE'
            ? 'The local provider did not return a usable assistant message. No advice was accepted.'
            : code.startsWith('LLM_PROVIDER') || code.startsWith('HTTP_')
              ? 'The local provider did not return a usable reply. Check that the server is running and serves the configured model ID.'
              : 'The live run did not produce validated advice. Inspect the recorded stages or try the scripted run.';
    observe({ type: 'failed', message });
  }
}
