import { pathToFileURL } from 'node:url';
import {
  type ActorAgentLlmProvider,
  type AgentTraceModel,
  type AgentTraceOptions,
  createLlmProvider,
} from '@actor-web/agent';
import { createTerminalTraceReporter } from '@actor-web/agent/terminal';
import { resolveLocalGeneration } from '@actor-web/example-local-generation';
import {
  type GatedChainOptions,
  type GatedChainResult,
  runGatedPromptChain,
} from './gated-chain.js';

const task = {
  documentId: 'delivery-policy',
  revision: 1,
  source: 'Orders ship within two business days.',
};
const quote = { documentId: task.documentId, revision: task.revision, quote: task.source };
const rejectedQuote = { ...quote, quote: 'Orders ship immediately.' };
const explanation = { ...quote, explanation: 'The stated shipping window is two business days.' };

function scriptedProvider(...candidates: object[]): ActorAgentLlmProvider {
  let step = 0;
  return () => {
    const content = candidates[step++];
    if (!content) throw new Error('Unexpected model call in the gated-chain fixture.');
    return {
      ok: true,
      value: { message: { role: 'assistant', content: JSON.stringify(content) } },
    };
  };
}

type Report = { result: GatedChainResult; modelCalls: number };
type DemoEnvironment = Readonly<Record<string, string | undefined>>;

async function run(
  provider: ActorAgentLlmProvider,
  trace: GatedChainOptions['trace']
): Promise<Report> {
  let modelCalls = 0;
  const countedProvider: ActorAgentLlmProvider = (request, context) => {
    modelCalls++;
    return provider(request, context);
  };
  const result = await runGatedPromptChain(task, {
    provider: countedProvider,
    signal: new AbortController().signal,
    trace,
  });
  return { result, modelCalls };
}

export async function runGatedChainDemo(
  args: readonly string[],
  env: DemoEnvironment,
  {
    fetch,
    onTrace,
  }: {
    readonly fetch?: typeof globalThis.fetch;
    readonly onTrace?: AgentTraceOptions['onEvent'];
  } = {}
): Promise<{ reports: Report[]; exitCode: number }> {
  const live = args.includes('--live');
  const local = args.includes('--local');
  const explicitResponses = args.includes('--responses');
  const summary = args.includes('--reasoning-summary');
  if (local && (live || explicitResponses || summary))
    throw new Error('--local cannot be combined with --live, --responses, or --reasoning-summary.');
  const flags = ['--local', '--live', '--responses', '--reasoning-summary', '--no-trace'];
  if (args.some((arg) => !flags.includes(arg)) || ((explicitResponses || summary) && !live)) {
    throw new Error(
      'Usage: gated-chain-demo [--no-trace] [--local | --live [--responses] [--reasoning-summary]]'
    );
  }
  const traceFor = (model: AgentTraceModel): GatedChainOptions['trace'] =>
    onTrace && !args.includes('--no-trace') ? { model, onEvent: onTrace } : undefined;
  if (!local && !live) {
    // Exercise first-pass acceptance, successful repair, and exhausted repair offline.
    const trace = traceFor({
      provider: 'scripted',
      model: 'delivery-policy-fixture',
      settings: { status: 'captured', value: {} },
    });
    return {
      reports: [
        await run(scriptedProvider(quote, explanation), trace),
        await run(scriptedProvider(rejectedQuote, quote, explanation), trace),
        await run(scriptedProvider(rejectedQuote, rejectedQuote), trace),
      ],
      exitCode: 0,
    };
  }

  if (live && !env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is required for --live.');
  const localGeneration = local ? resolveLocalGeneration(env) : undefined;
  const model = localGeneration
    ? localGeneration.model
    : (env.OPENAI_ANALYST_MODEL ?? 'gpt-4.1-mini');
  if (live && summary && model.startsWith('gpt-4.1')) {
    throw new Error('Select a reasoning-capable model for --reasoning-summary.');
  }
  const responses = live && (summary || explicitResponses || /(?:^|-)codex(?:-|$)/i.test(model));
  const provider = createLlmProvider({
    endpoint: localGeneration
      ? localGeneration.endpoint
      : responses
        ? 'https://api.openai.com/v1/responses'
        : 'https://api.openai.com/v1/chat/completions',
    model,
    ...(live ? { headers: { authorization: `Bearer ${env.OPENAI_API_KEY}` } } : {}),
    timeoutMs: 30_000,
    parallelToolCalls: false,
    ...(summary ? { reasoningSummary: 'auto' as const } : {}),
    fetch: local
      ? (url, init) => (fetch ?? globalThis.fetch)(url, { ...init, redirect: 'error' })
      : fetch,
  });
  const report = await run(
    provider,
    traceFor({
      provider: local ? 'local' : 'openai',
      model,
      settings: {
        status: 'captured',
        value: {
          api: responses ? 'responses' : 'chat-completions',
          reasoningSummary: summary ? 'auto' : null,
        },
      },
    })
  );
  return { reports: [report], exitCode: report.result.status === 'completed' ? 0 : 1 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const render = createTerminalTraceReporter({
    color: process.env.NO_COLOR === undefined && Boolean(process.stderr.isTTY),
    writeLine: (line) => console.error(line),
  });
  const { reports, exitCode } = await runGatedChainDemo(args, process.env, {
    onTrace(event) {
      render(event);
      if (
        event.type === 'output.validated' &&
        event.payload.validator.id === 'gated-chain.explain'
      ) {
        console.error(
          'EXPLAIN GATE SCOPE · Format and quote provenance only; factual support is not checked.'
        );
      }
    },
  });
  for (const report of reports) {
    if (
      !args.includes('--no-trace') &&
      report.result.status === 'rejected' &&
      report.result.stage === 'extract'
    ) {
      console.error(
        `EXPLAIN SKIPPED · Extract gate still rejected after repair (${report.modelCalls} model calls).`
      );
    }
    console.log(JSON.stringify(report));
  }
  process.exitCode = exitCode;
}
