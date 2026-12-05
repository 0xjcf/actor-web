import type {
  AgentTraceCapture,
  AgentTraceEvent,
  AgentTraceValidationCheck,
} from '@actor-web/agent';
import type { JsonValue } from '@actor-web/runtime';
import { startSourceReview } from './review.js';
import { createReviewScript, type ReviewCase, reviewAssignment } from './scripted-review.js';

export type ReviewStep =
  | { kind: 'assignment'; task: string; tools: readonly string[] }
  | { kind: 'request'; name: string; callId: string; input: JsonValue }
  | { kind: 'observed'; name: string; callId: string; path: string; source: string }
  | { kind: 'feedback'; name: string; callId: string; content: string }
  | { kind: 'refused'; name: string; callId: string; code: string }
  | { kind: 'candidate'; candidate: string }
  | {
      kind: 'validation';
      outcome: 'passed' | 'failed';
      checks: readonly AgentTraceValidationCheck[];
    };

function captured<T>(capture: AgentTraceCapture<T>): T {
  if (capture.status !== 'captured') throw new Error('Expected synthetic trace content.');
  return capture.value;
}

function projectSteps(events: readonly AgentTraceEvent[]): ReviewStep[] {
  const steps: ReviewStep[] = [];
  for (const event of events) {
    switch (event.type) {
      case 'model.requested': {
        const { tools, messages } = captured(event.payload.request);
        const last = messages.at(-1);
        if (event.payload.turn === 1 && last?.role === 'user') {
          steps.push({ kind: 'assignment', task: last.content, tools });
        } else if (last?.role === 'tool' && last.toolName && last.toolCallId) {
          steps.push({
            kind: 'feedback',
            name: last.toolName,
            callId: last.toolCallId,
            content: last.content,
          });
        }
        break;
      }
      case 'tool.requested': {
        const { name, toolCallId: callId, input } = event.payload;
        steps.push({ kind: 'request', name, callId, input: captured(input) });
        break;
      }
      case 'tool.observed': {
        const { name, toolCallId: callId, input, output } = event.payload;
        const path = captured(input);
        const source = captured(output);
        if (typeof path !== 'string' || typeof source !== 'string') {
          throw new Error('Expected a source read.');
        }
        steps.push({ kind: 'observed', name, callId, path, source });
        break;
      }
      case 'tool.rejected': {
        const { name, toolCallId: callId, failure } = event.payload;
        steps.push({ kind: 'refused', name, callId, code: failure.code });
        break;
      }
      case 'run.completed': {
        const candidate = captured(event.payload.output);
        if (typeof candidate !== 'string') throw new Error('Expected a raw text candidate.');
        steps.push({ kind: 'candidate', candidate });
        break;
      }
      case 'output.validated': {
        const { outcome, checks = [] } = event.payload;
        steps.push({ kind: 'validation', outcome, checks });
        break;
      }
    }
  }
  return steps;
}

export async function runReviewLesson(scenario: ReviewCase, signal = new AbortController().signal) {
  const review = startSourceReview(
    reviewAssignment,
    {
      signal,
      provider: createReviewScript(scenario),
      // Content capture is only for this fixed, browser-local fixture.
      trace: {
        capture: 'content',
        methodRevision: 'source-review-lesson/v1',
        model: {
          provider: 'scripted',
          model: 'source-review',
          settings: { status: 'captured', value: {} },
        },
        maxEvents: 24,
        maxBytes: 24 * 1024,
        maxContentBytes: 4096,
      },
    },
    { assignmentId: `lesson-review:${scenario}`, revision: 1 }
  );
  const citation = await review.result.catch(() => null);
  signal.throwIfAborted();
  const trace = review.readTrace();
  if (!trace || trace.completeness.status !== 'complete') {
    throw new Error('The review trace was incomplete.');
  }
  const steps = projectSteps(trace.events);
  const final = steps.at(-1);
  if (
    (final?.kind !== 'validation' && final?.kind !== 'refused') ||
    (final.kind === 'validation' && (final.outcome === 'passed') !== (citation !== null))
  ) {
    throw new Error('The review ended without a tool refusal or validation verdict.');
  }
  const { modelCalls, toolCalls } = trace.metrics;
  return { steps, citation, modelCalls, toolCalls };
}
