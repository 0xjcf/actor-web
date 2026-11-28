import type { ActorAgentLlmProvider } from '@actor-web/agent';
import {
  type AgentRunEvidenceBinding,
  AgentRunnerError,
  createAgent,
  createRunObservations,
} from '@actor-web/agent/runner';
import { defineTool, structured } from '@actor-web/agent/zod';
import { z } from 'zod';

type Assignment = {
  readonly request: string;
  readonly files: readonly { readonly path: string; readonly source: string }[];
};

type ReviewOptions = {
  readonly provider: ActorAgentLlmProvider;
  readonly signal?: AbortSignal;
  readonly onTool?: (name: 'read_source' | 'list_sources') => void;
};

const citation = z.strictObject({ path: z.string(), excerpt: z.string().trim().min(1) });

export function startSourceReview(
  { request, files }: Assignment,
  { provider, signal = new AbortController().signal, onTool }: ReviewOptions,
  binding?: AgentRunEvidenceBinding
) {
  signal.throwIfAborted();
  // Pin source text on the host. Only the request and paths go into the model task.
  const sources = Object.fromEntries(files.map(({ path, source }) => [path, source] as const));
  const paths = files.map(({ path }) => path);
  if (Object.keys(sources).length !== paths.length) {
    throw new AgentRunnerError('INVALID_ASSIGNMENT', 'Assigned paths must be unique.');
  }
  const reads = createRunObservations<'read_source', { path: string; source: string }>();

  const readSource = defineTool({
    name: 'read_source',
    description: 'Read one source file from the assigned inventory.',
    input: z.strictObject({ path: z.string().min(1) }),
    output: z.string(),
    check({ path }) {
      if (!Object.hasOwn(sources, path)) {
        throw new AgentRunnerError('PATH_DENIED', 'The path is not in the assigned inventory.');
      }
    },
    execute({ path }) {
      const accept = reads.attempt('read_source', 'model');
      onTool?.('read_source');
      signal.throwIfAborted();
      const source = sources[path];
      accept({ path, source });
      return source;
    },
  });
  const task = { request, paths };
  const agent = createAgent({
    spec: {
      purpose: 'review',
      systemPrompt: 'Read a source with read_source and cite an exact excerpt from its result.',
      tools: [readSource.declaration],
      output: structured(citation, {
        checks: [
          {
            id: 'evidence.citation-match',
            code: 'CITATION_NOT_OBSERVED',
            check: ({ path, excerpt }) =>
              reads.observations.some((read) => read.path === path && read.source.includes(excerpt))
                ? undefined
                : 'The citation does not match a source read in this run.',
          },
        ],
      }),
    },
    provider,
    grants: ['read_source'],
    tools: [
      readSource.handler,
      // This registered probe is never granted or advertised to the provider.
      {
        name: 'list_sources',
        validateInput: () => ({ value: undefined }),
        execute() {
          onTool?.('list_sources');
          return paths;
        },
      },
    ],
    limits: {
      providerTimeoutMs: 500,
      askTimeoutMs: 1000,
      toolTimeoutMs: 250,
      runTimeoutMs: 3000,
      maxToolCallsPerBatch: 1,
      maxModelTurns: 2,
      maxToolAttempts: 1,
      maxPayloadBytes: 64 * 1024,
    },
  });
  return agent.start({ ...task, signal }, binding);
}
