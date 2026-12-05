import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import {
  type ActorAgentLlmProvider,
  type AgentTraceProfile,
  createLlmProvider,
  serializeAgentTraceJsonl,
} from '@actor-web/agent';
import { createTerminalTraceReporter } from '@actor-web/agent/terminal';
import { resolveLocalGeneration } from '@actor-web/example-local-generation';
import { type AnalystOptions, createAnalyst } from './analyst.js';
import { createAnalyst as createBaseline } from './baseline-analyst.js';
import { scriptedProvider as baselineProvider } from './baseline-scripted-provider.js';
import { scriptedProvider } from './scripted-provider.js';

const args = process.argv.slice(2);
const live = args.includes('--live');
const local = args.includes('--local');
const baseline = args.includes('--baseline');
const json = args.includes('--json');
const summary = args.includes('--reasoning-summary');
const responses = summary || args.includes('--responses');
if (local && (live || responses))
  throw new Error('--local cannot be combined with --live, --responses, or --reasoning-summary.');
const exampleMode = args.includes('--no-tool-examples') ? 'off' : 'description';
const profileIndex = args.indexOf('--trace-profile');
const requestedProfile = profileIndex < 0 ? 'evaluation' : args[profileIndex + 1];
if (
  requestedProfile !== 'off' &&
  requestedProfile !== 'metadata' &&
  requestedProfile !== 'evaluation'
) {
  throw new Error('--trace-profile requires off, metadata, or evaluation.');
}
const traceProfile: AgentTraceProfile = requestedProfile;
const traceFileIndex = args.indexOf('--trace-file');
const traceFile = traceFileIndex < 0 ? undefined : args[traceFileIndex + 1];
if (traceFileIndex >= 0 && (!traceFile || traceFile.startsWith('--')))
  throw new Error('--trace-file requires a path.');
if (traceFile && traceProfile === 'off') {
  throw new Error('--trace-file requires an enabled trace profile.');
}
const color =
  !json &&
  !args.includes('--no-color') &&
  (args.includes('--color') ||
    (process.env.NO_COLOR === undefined && Boolean(process.stdout.isTTY)));
const localGeneration = local ? resolveLocalGeneration(process.env) : undefined;
const hostedModel = process.env.OPENAI_ANALYST_MODEL ?? 'gpt-4.1-mini';
const model = localGeneration?.model ?? hostedModel;
if (live && !process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is required for --live.');
if (live && summary && model.startsWith('gpt-4.1'))
  throw new Error(
    'Select a reasoning-capable model for --reasoning-summary. GPT-4.1 has no native reasoning summary.'
  );
const provider: ActorAgentLlmProvider =
  local || live
    ? createLlmProvider({
        endpoint: localGeneration
          ? localGeneration.endpoint
          : responses
            ? 'https://api.openai.com/v1/responses'
            : 'https://api.openai.com/v1/chat/completions',
        model,
        ...(live ? { headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}` } } : {}),
        timeoutMs: 30_000,
        parallelToolCalls: false,
        ...(summary ? { reasoningSummary: 'auto' as const } : {}),
        fetch: local ? (url, init) => fetch(url, { ...init, redirect: 'error' }) : undefined,
      })
    : baseline
      ? baselineProvider
      : scriptedProvider;
const runId = randomUUID();
const options: AnalystOptions = {
  provider,
  traceProfile,
  model: {
    provider: local ? 'local' : live ? 'openai' : 'scripted',
    model: local || live ? model : 'retail-fixture',
    settings: {
      status: 'captured',
      value:
        local || live
          ? {
              api: responses ? 'responses' : 'chat-completions',
              parallelToolCalls: false,
              reasoningSummary: summary ? 'auto' : null,
            }
          : {},
    },
  },
  onTrace: json ? undefined : createTerminalTraceReporter({ color }),
};
const analyst = baseline
  ? createBaseline({ ...options, toolExampleMode: exampleMode })
  : createAnalyst(options);
const started = performance.now();
let durationMs: number | undefined;
try {
  const run = analyst.startAnalysis({ productId: 'P005' }, { runId });
  const result = await run.result.finally(() => {
    durationMs = Math.round(performance.now() - started);
    if (!json && !traceFile) return;
    const snapshot = run.readTrace();
    if (!snapshot) return;
    const trace = serializeAgentTraceJsonl(snapshot);
    if (traceFile) {
      try {
        appendFileSync(traceFile, trace, { mode: 0o600 });
      } catch {
        // File delivery is separate from runner capture and analysis acceptance.
        console.error(
          JSON.stringify({
            type: 'analyst.trace_export_failed',
            runId,
            code: 'TRACE_FILE_WRITE_FAILED',
          })
        );
      }
    }
    if (json) process.stdout.write(trace);
  });
  const report = {
    type: 'analyst.result',
    runId,
    mode: local ? 'local' : live ? 'live' : 'scripted',
    model: local || live ? model : null,
    methodRevision: baseline ? 'retail-analyst-v4' : 'retail-analyst-v5-edge',
    toolExampleMode: baseline ? exampleMode : 'not-applicable',
    hostReads: result.observations.filter((o) => o.name !== 'find_largest_sales_increase').length,
    calculations: result.observations.filter((o) => o.name === 'find_largest_sales_increase')
      .length,
    traceProfile,
    analysis: result.analysis,
    ...result.metrics,
    durationMs,
    traceTruncated: result.traceTruncated,
    traceDeliveryFailures: result.traceDeliveryFailures,
    traceCompleteness: result.traceCompleteness,
  };
  console.log(
    json
      ? JSON.stringify(report)
      : `\n${'═'.repeat(76)}\nRUN METRICS\n${JSON.stringify(report, null, 2)}\n${'═'.repeat(76)}`
  );
} catch (error) {
  // No provider headers, opaque continuation state, or raw SDK errors are printed.
  console.error(
    JSON.stringify({
      type: 'analyst.failed',
      runId,
      code: error && typeof error === 'object' && 'code' in error ? error.code : 'ANALYST_FAILED',
      durationMs: durationMs ?? Math.round(performance.now() - started),
    })
  );
  process.exitCode = 1;
}
