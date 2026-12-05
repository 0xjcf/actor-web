import {
  type ActorAgentLlmProvider,
  AGENT_TRACE_SCHEMA_VERSION,
  type AgentRunSettlement,
  type AgentTraceConfiguration,
  type AgentTraceModel,
  type AgentTraceProfile,
  type AgentTraceRecord,
  type CreateAgentOptions,
  createAgent,
  createLlmProvider,
  type ModelToolDefinition,
  serializeAgentTraceJsonl,
} from '@actor-web/agent';
import {
  type ActorAgentLoopReply,
  createAgentLoopBehavior,
  createLlmToolRegistry,
} from '@actor-web/agent/loop';
import {
  type AgentRunner,
  type AgentRunRequest,
  type AgentSpec,
  type AgentToolExample,
  bindAgentSpec,
  type FocusedAgent,
} from '@actor-web/agent/portable';
import { type AgentRunnerOptions, createAgentRunner } from '@actor-web/agent/runner';
import { createTerminalTraceReporter } from '@actor-web/agent/terminal';
import { defineTool, structured } from '@actor-web/agent/zod';
import type { ActorSystem } from '@actor-web/runtime';
import { z } from 'zod';
import './trace-contract.js';

// Negative type queries are checked without importing a missing value at runtime.
// @ts-expect-error Use ModelToolDefinition.
export type LegacyTool = import('@actor-web/agent').ActorAgentToolDefinition;
// @ts-expect-error The raw executor doesn't provide the hosted factory.
export type WrongRunner = typeof import('@actor-web/agent/runner').createAgent;
// @ts-expect-error Shared errors belong to the agent root.
export type WrongError = typeof import('@actor-web/agent/runner').AgentRunnerError;
// @ts-expect-error Portable binding is only named bindAgentSpec.
export type WrongBinding = typeof import('@actor-web/agent/portable').createAgent;
// @ts-expect-error The low-level loop lives on /loop.
export type WrongLoop = typeof import('@actor-web/agent').createAgentLoopBehavior;

const configuredProvider = createLlmProvider({
  endpoint: 'https://example.invalid',
  model: 'test',
  providerName: 'fixture',
  temperature: 0,
  maxOutputTokens: 64,
});
const httpProvider: ActorAgentLlmProvider = configuredProvider;
const modelMetadata: AgentTraceModel = configuredProvider.modelMetadata;
void modelMetadata;
const provider: ActorAgentLlmProvider = ({ messages }, { signal }) =>
  signal.aborted
    ? { ok: false, error: { code: 'CANCELLED', message: 'Cancelled.' } }
    : { ok: true, value: { message: { role: 'assistant', content: messages[0]?.content ?? '' } } };
const modelTool: ModelToolDefinition = {
  name: 'read',
  inputSchema: { type: 'object' },
};
void [httpProvider, modelTool, createLlmToolRegistry({ llm: provider }).llm];

declare const system: ActorSystem;
void system.spawn(createAgentLoopBehavior()).then((loop) => {
  const steps: number = loop.getSnapshot().context.steps;
  const reply: Promise<ActorAgentLoopReply> = loop.ask({ type: 'CONTINUE_AGENT' });
  // @ts-expect-error A spawned loop does not accept unrelated commands.
  void loop.send({ type: 'RESET' });
  void [steps, reply];
});

type Task = { allowedPaths: string[] };
declare const runner: AgentRunner<Task, 'review'>;
const sample = { input: { path: 'example' }, result: ['line'] } as const satisfies AgentToolExample;
const reviewer = bindAgentSpec(runner, {
  purpose: 'review',
  systemPrompt: 'Review the supplied files.',
  tools: [{ name: 'read', description: 'Read lines.', parameters: {}, examples: [sample] }],
  output: structured(z.strictObject({ path: z.string() }), {
    check: (finding, task: Task) =>
      task.allowedPaths.includes(finding.path) ? undefined : 'ungranted',
    validator: { id: 'source-review', revision: '1' },
  }),
});
const typed: FocusedAgent<{ path: string }, Task, 'review'> = reviewer;
void typed;
// @ts-expect-error The runner does not support Build.
bindAgentSpec(runner, { purpose: 'build', tools: [], systemPrompt: '', parse: String });
// @ts-expect-error A task requires its allowed paths.
void reviewer.run({ signal: new AbortController().signal });
// @ts-expect-error Inferred structured content is not a raw string.
const wrong: Promise<string> = reviewer.run({
  allowedPaths: [],
  signal: new AbortController().signal,
});
void wrong;

declare const runnerOptions: AgentRunnerOptions<Task, 'review'>;
const { tools: toolHandlers, ...hostOptions } = runnerOptions;
const spec: AgentSpec<{ path: string }, Task, 'review'> = {
  purpose: 'review',
  systemPrompt: 'Review the supplied files.',
  tools: [],
  output: structured(z.strictObject({ path: z.string() }), {
    check: (finding, task: Task) =>
      task.allowedPaths.includes(finding.path) ? undefined : 'ungranted',
  }),
};
const agentOptions: CreateAgentOptions<{ path: string }, Task, 'review'> = {
  ...hostOptions,
  spec,
};
const localAgent = createAgent({ ...agentOptions, toolHandlers });
// @ts-expect-error Portable binding is not a second overload of the root factory.
createAgent(runner, spec);
const typedLocal: FocusedAgent<{ path: string }, Task, 'review'> = localAgent;
void [agentOptions, typedLocal];
// @ts-expect-error Factory-inferred assignments require allowed paths.
void localAgent.run({ signal: new AbortController().signal });
// @ts-expect-error The factory returns structured content, not raw text.
const wrongLocal: Promise<string> = localAgent.run({
  allowedPaths: [],
  signal: new AbortController().signal,
});
void wrongLocal;
const startOptions = { signal: new AbortController().signal };
const plainLocal = localAgent.start({ allowedPaths: [] }, startOptions);
const rawLocal: Promise<string> = plainLocal.result;
const observedLocal = localAgent.start(
  { allowedPaths: [] },
  { ...startOptions, evidence: { assignmentId: 'fixture.1', revision: 0 } }
);
const plainCandidate: Promise<{ path: string }> = plainLocal.validateOutput();
const observedCandidate: Promise<{ path: string }> = observedLocal.validateOutput();
const overridden: Promise<number> = plainLocal.validateOutput((raw) => raw.length);
void [rawLocal, plainCandidate, observedCandidate, overridden, observedLocal.readEvidence()];
// @ts-expect-error A start without evidence does not expose local receipts.
void plainLocal.readEvidence();
// @ts-expect-error Start preserves the required task shape.
void localAgent.start({}, startOptions);
// @ts-expect-error A runner-only spec has no required output parser.
createAgent(hostOptions);
createAgent({
  ...hostOptions,
  // @ts-expect-error A spec must choose output or parse, not both.
  spec: { ...spec, parse: (_raw: string, _task: Task) => ({ path: '' }) },
});
// @ts-expect-error The hosted factory uses toolHandlers, not top-level tools.
createAgent({ ...hostOptions, spec, tools: [] });
const { maxModelTurns, ...missingModelTurns } = runnerOptions.limits;
const modelTurns: number = maxModelTurns;
void modelTurns;
// @ts-expect-error The model-turn limit is required.
createAgentRunner({ ...runnerOptions, limits: missingModelTurns });
const local = createAgentRunner({ ...runnerOptions, toolExampleMode: 'description' });
const portableRunner: AgentRunner<Task, 'review'> = local;
const request: AgentRunRequest<Task, 'review'> = {
  purpose: 'review',
  systemPrompt: runnerOptions.spec.systemPrompt,
  tools: [],
  task: { allowedPaths: [] },
  signal: new AbortController().signal,
};
const raw: Promise<string> = portableRunner.run(request);
const cleanup: Promise<AgentRunSettlement> = local.start(request).waitForSettlement(0);
const observed = local.start(request, { assignmentId: 'fixture.1', revision: 0 });
const validated: Promise<number> = observed.validateOutput(async (raw) => raw.length);
// @ts-expect-error The lower-level runner has no bound output parser.
void observed.validateOutput();
void raw;
void cleanup;
void observed.readEvidence();
void observed.readTrace();
void validated;

const tracedRunner = createAgentRunner({
  ...runnerOptions,
  trace: {
    methodRevision: 'test-v1',
    capture: 'content',
    model: {
      provider: 'fixture',
      model: 'scripted',
      settings: { status: 'omitted', reason: 'unavailable' },
    },
    onEvent(event) {
      if (event.type === 'model.requested') {
        const turn: number = event.payload.turn;
        void turn;
      }
    },
  },
});
void tracedRunner.start(request).readTrace()?.completeness;

function traceFor(profile: AgentTraceProfile): AgentTraceConfiguration {
  return profile === 'off'
    ? { profile }
    : {
        profile,
        onEvent: createTerminalTraceReporter(),
        methodRevision: 'test-v1',
      };
}
const profiled = createAgentRunner({ ...runnerOptions, trace: traceFor('evaluation') });
const snapshot = profiled.start(request).readTrace();
if (snapshot) {
  const version: 1 = AGENT_TRACE_SCHEMA_VERSION;
  const jsonl: string = serializeAgentTraceJsonl(snapshot);
  const record: AgentTraceRecord = JSON.parse(jsonl.trimEnd().split('\n').at(-1) ?? '');
  if (record.type === 'agent.trace.summary') void record.metrics;
  void version;
}
// @ts-expect-error A named profile cannot override capture.
const contradictoryTrace: AgentTraceConfiguration = { profile: 'off', capture: 'content' };
void contradictoryTrace;

const typedTool = defineTool({
  name: 'double',
  description: 'Double a count.',
  input: z.strictObject({ count: z.number() }),
  output: z.strictObject({ doubled: z.number() }),
  execute({ count }) {
    const inferred: number = count;
    // @ts-expect-error Handler inputs are inferred from the input schema.
    const wrong: string = count;
    void wrong;
    return { doubled: inferred * 2 };
  },
});
void typedTool;
