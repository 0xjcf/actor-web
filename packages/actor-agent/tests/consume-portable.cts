import agent = require('@actor-web/agent');
import loops = require('@actor-web/agent/loop');
import runners = require('@actor-web/agent/runner');
import portable = require('@actor-web/agent/portable');
import terminal = require('@actor-web/agent/terminal');
import codec = require('@actor-web/agent/zod');

import type { ActorSystem } from '@actor-web/runtime' with { 'resolution-mode': 'import' };

import { z } from 'zod';

const llm: 'llm' = loops.LLM_TOOL_NAME;
const providerOptions: agent.LlmProviderOptions = {
  endpoint: 'https://example.invalid',
  model: 'test',
  providerName: 'fixture',
  temperature: 0,
  maxOutputTokens: 64,
};
const configuredProvider = agent.createLlmProvider(providerOptions);
const provider: agent.ActorAgentLlmProvider = configuredProvider;
const modelMetadata: agent.AgentTraceModel = configuredProvider.modelMetadata;
void [llm, provider, modelMetadata];

declare const system: ActorSystem;
void system.spawn(loops.createAgentLoopBehavior()).then((loop) => {
  const steps: number = loop.getSnapshot().context.steps;
  const reply: Promise<loops.ActorAgentLoopReply> = loop.ask({ type: 'CONTINUE_AGENT' });
  // @ts-expect-error A spawned loop does not accept unrelated commands.
  void loop.send({ type: 'RESET' });
  void [steps, reply];
});

const modelTool: agent.ModelToolDefinition = { name: 'inspect', inputSchema: {} };
const registry: loops.ActorAgentToolRegistry = loops.createLlmToolRegistry({ llm: provider });
void [modelTool, registry.llm];
// @ts-expect-error The removed tool metadata name is not part of the package contract.
export type LegacyToolDefinition = agent.ActorAgentToolDefinition;
// @ts-expect-error The low-level loop is no longer available at the root.
void agent.createAgentLoopBehavior;
// @ts-expect-error The compatibility registry name does not exist on /loop.
void loops.createActorAgentToolRegistry;
// @ts-expect-error The raw runner's errors have one constructor, exported at the root.
void runners.AgentRunnerError;

declare const runner: portable.AgentRunner<{ request: string }, 'build'>;
const sample: portable.AgentToolExample = { input: {}, result: null };
const builder = portable.bindAgentSpec(runner, {
  purpose: 'build',
  systemPrompt: 'Implement the assignment.',
  tools: [{ name: 'inspect', description: 'Inspect state.', parameters: {}, examples: [sample] }],
  output: codec.structured(z.strictObject({ summary: z.string() }), {
    validator: { id: 'build-output', revision: '1' },
  }),
});
const result: Promise<{ summary: string }> = builder.run({
  request: 'Update the component.',
  signal: new AbortController().signal,
});
void result;

declare const runnerOptions: runners.AgentRunnerOptions<{ request: string }, 'build'>;
const { tools: _tools, ...hostOptions } = runnerOptions;
const spec = {
  purpose: 'build' as const,
  systemPrompt: 'Implement the assignment.',
  tools: [],
  parse: (raw: string, task: { request: string }) => ({ summary: raw, request: task.request }),
} satisfies portable.AgentSpec<{ summary: string; request: string }, { request: string }, 'build'>;
const localAgent = agent.createAgent({ ...hostOptions, spec });
// @ts-expect-error The raw runner does not export the hosted factory.
void runners.createAgent;
// @ts-expect-error Portable binding is only named bindAgentSpec.
void portable.createAgent;
const typedLocal: portable.FocusedAgent<
  { summary: string; request: string },
  { request: string },
  'build'
> = localAgent;
void typedLocal;
// @ts-expect-error The factory preserves the required task shape.
void localAgent.run({ signal: new AbortController().signal });
const observedLocal = localAgent.start(
  { request: 'Update the component.' },
  {
    signal: new AbortController().signal,
    evidence: { assignmentId: 'fixture.1', revision: 0 },
  }
);
const hostedValidated: Promise<{ summary: string; request: string }> =
  observedLocal.validateOutput();
void [hostedValidated, observedLocal.readEvidence()];
const { maxToolAttempts, maxPayloadBytes, ...missingToolAndPayloadLimits } = runnerOptions.limits;
runners.createAgentRunner({
  ...runnerOptions,
  // @ts-expect-error The byte limit is required.
  limits: { ...missingToolAndPayloadLimits, maxToolAttempts },
});
runners.createAgentRunner({
  ...runnerOptions,
  // @ts-expect-error The tool-attempt limit is required.
  limits: { ...missingToolAndPayloadLimits, maxPayloadBytes },
});
const local = runners.createAgentRunner({ ...runnerOptions, toolExampleMode: 'off' });
const portableRunner: portable.AgentRunner<{ request: string }, 'build'> = local;
const request: portable.AgentRunRequest<{ request: string }, 'build'> = {
  purpose: 'build',
  systemPrompt: runnerOptions.spec.systemPrompt,
  tools: [],
  task: { request: 'Update the component.' },
  signal: new AbortController().signal,
};
const raw: Promise<string> = portableRunner.run(request);
const handle: runners.AgentRunHandle = local.start(request);
const cleanup: Promise<agent.AgentRunSettlement> = handle.waitForSettlement(100);
const observed: runners.ObservedAgentRunHandle = local.start(request, {
  assignmentId: 'fixture.1',
  revision: 0,
});
const validated: Promise<{ length: number }> = observed.validateOutput((raw) => ({
  length: raw.length,
}));
// @ts-expect-error Unbound execution handles do not expose validation evidence.
void handle.validateOutput(String);
void raw;
void cleanup;
void validated;
void observed.readEvidence();

const tracePayload: agent.AgentTracePayload = {
  type: 'run.completed',
  output: { status: 'captured', value: { answer: 200 } },
};
const traceCompleteness: agent.AgentTraceCompleteness = { status: 'complete' };
const sink: agent.AgentTraceOptions['onEvent'] = terminal.createTerminalTraceReporter();
void [tracePayload, traceCompleteness, sink];
const disabledTrace: agent.AgentTraceConfiguration = { profile: 'off' };
const attributedTrace: agent.AgentTraceConfiguration = {
  profile: 'metadata',
  methodRevision: 'fixture',
};
runners.createAgentRunner({ ...runnerOptions, provider, trace: attributedTrace });
const profiled = runners.createAgentRunner({ ...runnerOptions, trace: disabledTrace });
const snapshot = profiled.start(request).readTrace();
if (snapshot) {
  const version: 1 = agent.AGENT_TRACE_SCHEMA_VERSION;
  const jsonl: string = agent.serializeAgentTraceJsonl(snapshot);
  void [version, jsonl];
}
