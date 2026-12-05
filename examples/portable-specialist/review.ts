import {
  type ActorAgentLlmProvider,
  type AgentRunEvidenceBinding,
  AgentRunnerError,
  type AgentTraceConfiguration,
  createAgent,
} from '@actor-web/agent';
import { structured } from '@actor-web/agent/zod';
import { z } from 'zod';

type Assignment = {
  readonly request: string;
  readonly files: readonly { readonly path: string; readonly source: string }[];
};

type ReviewOptions = {
  readonly provider: ActorAgentLlmProvider;
  readonly signal?: AbortSignal;
  readonly onTool?: (name: 'read_source' | 'list_sources') => void;
  readonly trace?: AgentTraceConfiguration;
};

type Citation = { readonly path: string; readonly excerpt: string };
type ReadReceipt = { readonly path: string; readonly source: string };

const readSourceInput = z.strictObject({ path: z.string().min(1) });
const readSource = {
  name: 'read_source' as const,
  description: 'Read one source file from the assigned inventory.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', minLength: 1 } },
    required: ['path'],
    additionalProperties: false,
  },
};
const citation = z.strictObject({ path: z.string(), excerpt: z.string().trim().min(1) });

/** Observations `read_source` returned in one run. Not the assigned inventory. */
function createReadReceiptLedger() {
  const receipts: ReadReceipt[] = [];
  return {
    record(path: string, source: string) {
      receipts.push({ path, source });
    },
    matches(finding: Citation) {
      return receipts.some(
        ({ path, source }) => path === finding.path && source.includes(finding.excerpt)
      );
    },
  };
}

function reviewSpec(ledger: ReturnType<typeof createReadReceiptLedger>) {
  return {
    purpose: 'review' as const,
    systemPrompt: 'Read an assigned source, then cite an excerpt that call returned.',
    tools: [readSource],
    output: structured(citation, {
      check: (finding) =>
        ledger.matches(finding)
          ? undefined
          : 'The citation does not match a read_source result from this run.',
    }),
  };
}

function prepareReview(
  assignment: Assignment,
  { provider, signal = new AbortController().signal, onTool, trace }: ReviewOptions
) {
  signal.throwIfAborted();
  const snapshot = {
    request: assignment.request,
    files: assignment.files.map(({ path, source }) => ({ path, source })),
  };
  const sources = new Map(snapshot.files.map(({ path, source }) => [path, source]));
  if (sources.size !== snapshot.files.length) {
    throw new AgentRunnerError('INVALID_ASSIGNMENT', 'Assigned paths must be unique.');
  }
  const ledger = createReadReceiptLedger();
  const spec = reviewSpec(ledger);

  const agent = createAgent({
    spec,
    provider,
    ...(trace === undefined ? {} : { trace }),
    grants: [readSource.name],
    toolHandlers: [
      {
        name: readSource.name,
        validateInput(input) {
          const result = readSourceInput.safeParse(input);
          if (!result.success) {
            throw new AgentRunnerError('INVALID_TOOL_INPUT', 'Expected one source path.');
          }
          if (!sources.has(result.data.path)) {
            throw new AgentRunnerError('PATH_DENIED', 'The path is not in the assigned inventory.');
          }
          return { value: result.data.path };
        },
        execute(path) {
          if (typeof path !== 'string') throw new Error('Expected a validated source path.');
          onTool?.('read_source');
          signal.throwIfAborted();
          const source = sources.get(path);
          // Record only the value this call returns, not a later inventory lookup.
          if (typeof source === 'string') ledger.record(path, source);
          return source;
        },
      },
      // This registered probe is never granted or advertised to the provider.
      {
        name: 'list_sources',
        validateInput: () => ({ value: undefined }),
        execute() {
          onTool?.('list_sources');
          return [...sources.keys()];
        },
      },
    ],
    encodeTask: (task: Assignment) =>
      JSON.stringify({ request: task.request, paths: task.files.map(({ path }) => path) }),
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
  return { agent, snapshot, signal };
}

export async function runSourceReview(
  assignment: Assignment,
  options: ReviewOptions
): Promise<{ path: string; excerpt: string }> {
  const { agent, snapshot, signal } = prepareReview(assignment, options);
  const finding = await agent.run({ ...snapshot, signal });
  signal.throwIfAborted();
  return finding;
}

/** Starts the scripted specialist with host-side citation validation and local evidence. */
export function startSourceReview(
  assignment: Assignment,
  options: ReviewOptions,
  binding: AgentRunEvidenceBinding
) {
  const { agent, snapshot, signal } = prepareReview(assignment, options);
  const handle = agent.start(snapshot, { signal, evidence: binding });
  // Same per-run ledger as agent.run: spec.output parses against read receipts only.
  const result = handle.validateOutput().then((finding) => {
    signal.throwIfAborted();
    return finding;
  });
  // A host may collect evidence before consuming a rejected citation.
  void result.catch(() => {});
  return {
    result,
    readEvidence: handle.readEvidence,
    readTrace: handle.readTrace,
    waitForSettlement: handle.waitForSettlement,
  };
}
