import type { AnalystOptions } from './analyst.js';
import { createAnalyst } from './analyst.js';
import type { LessonEvent } from './lesson-events.js';
import { scriptedProvider } from './scripted-provider.js';

type Observe = (event: LessonEvent) => void;
type LessonOptions = Pick<
  AnalystOptions,
  'provider' | 'model' | 'providerTimeoutMs' | 'briefAdvisory'
>;
let runSerial = 0;

export async function runLesson(
  { provider, model, providerTimeoutMs, briefAdvisory }: LessonOptions,
  observe: Observe,
  signal?: AbortSignal
) {
  const analyst = createAnalyst({
    provider,
    providerTimeoutMs,
    briefAdvisory,
    model,
    traceProfile: 'evaluation',
    onFacts: (facts) => observe({ type: 'facts', facts }),
    onTrace: (event) => {
      switch (event.type) {
        case 'model.requested': {
          // Both modes use only the synthetic task. Do not forward raw events or provider replies.
          const { model, modelCallId, request } = event.payload;
          const captured = request.status === 'captured' ? request.value : undefined;
          observe({
            type: 'requested',
            provider: model.provider,
            model: model.model,
            callId: modelCallId,
            system: captured?.system,
            assignment: captured?.messages.find(({ role }) => role === 'user')?.content,
            tools: captured?.tools ?? [],
          });
          break;
        }
        case 'model.returned':
          observe({
            type: 'returned',
            callId: event.payload.modelCallId,
            durationMs: Math.round(event.payload.durationMs),
          });
          break;
        case 'model.failed':
          observe({
            type: 'provider-failed',
            callId: event.payload.modelCallId,
            durationMs: Math.round(event.payload.durationMs),
            code: event.payload.failure.code,
          });
          break;
        case 'output.validated':
          observe({
            type: 'validated',
            validator: event.payload.validator.id,
            revision: event.payload.validator.revision,
            passed: event.payload.outcome === 'passed',
          });
          break;
      }
    },
  });
  const result = await analyst.analyze(
    { productId: 'P005' },
    { signal, runId: `retail-lesson-${++runSerial}` }
  );
  if (!result.metrics) throw new Error('Expected metrics for the retail lesson.');
  observe({
    type: 'complete',
    advisory: result.analysis.advisory,
    modelCalls: result.metrics.modelCalls,
    toolCalls: result.metrics.toolCalls,
  });
  return result;
}

export function runScriptedLesson(observe: Observe = () => {}, signal?: AbortSignal) {
  return runLesson(
    {
      provider: scriptedProvider,
      model: {
        provider: 'scripted',
        model: 'retail-fixture',
        settings: { status: 'omitted', reason: 'unavailable' },
      },
    },
    observe,
    signal
  );
}
