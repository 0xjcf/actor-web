import type { ActorAgentLlmProvider } from '@actor-web/agent';

const path = 'src/example.ts';
const source = 'export const greeting = "hello";';
const callId = 'read-1';

export const reviewAssignment = {
  request: 'Cite the exported greeting.',
  files: [{ path, source }],
} as const;

export type ReviewCase = 'grounded' | 'wrong-path' | 'ungranted' | 'unread';

function cite(excerpt: string) {
  return {
    ok: true,
    value: { message: { role: 'assistant', content: JSON.stringify({ path, excerpt }) } },
  } as const;
}

export function createReviewScript(scenario: ReviewCase): ActorAgentLlmProvider {
  return (request) => {
    const last = request.messages.at(-1);
    if (last?.role === 'user') {
      // Deliberately guess the exact fixture text without reading it.
      if (scenario === 'unread') return cite(source);
      const toolCall =
        scenario === 'ungranted'
          ? { id: callId, name: 'list_sources', input: {} }
          : {
              id: callId,
              name: 'read_source',
              input: { path: scenario === 'wrong-path' ? 'src/not-assigned.ts' : path },
            };
      return {
        ok: true,
        value: { message: { role: 'assistant', content: '', toolCalls: [toolCall] } },
      };
    }
    if (
      scenario === 'grounded' &&
      last?.role === 'tool' &&
      last.toolCallId === callId &&
      last.toolName === 'read_source'
    ) {
      const result: { readonly ok?: unknown; readonly output?: unknown } = JSON.parse(last.content);
      if (result.ok === true && typeof result.output === 'string') return cite(result.output);
    }
    return {
      ok: false,
      error: { code: 'UNEXPECTED_SCRIPT_STEP', message: 'Expected a source read.' },
    };
  };
}
