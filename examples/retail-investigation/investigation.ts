import type { ActorAgentLlmProvider, AgentTraceOptions, AgentTraceProfile } from '@actor-web/agent';
import {
  type AgentRunHandle,
  AgentRunnerError,
  createAgent,
  createRunObservations,
} from '@actor-web/agent/runner';
import { defineTool, structured } from '@actor-web/agent/zod';
import { z } from 'zod';
import { boundedDataPort } from './data-port.js';
import {
  Assessment,
  calculateSpike,
  checkAssessment,
  type DataPort,
  type Observation,
  Packet,
  Scope,
  type Source,
  sources,
  validatePacket,
} from './evidence.js';
import { nextSource } from './policy.js';
import { investigationSystemPrompt } from './prompts.js';
import { type Reconciliation, reconcile, synthesisReason } from './reconciliation.js';
import { type SynthesisPrompt, synthesisPrompts, synthesisSources } from './synthesis.js';

export const controlStrategies = ['fixed', 'rules', 'adaptive'] as const;
export const strategies = [...controlStrategies, 'hybrid'] as const;
export type Strategy = (typeof strategies)[number];
export const readInstructions = {
  standard:
    'Choose follow-up reads based on what could distinguish explanations. Do not follow a mandatory checklist.',
  discriminate:
    'Start from the observed evidence. Request a read only if a plausible result would change your finding or status. In the tool reason name the open question and the distinguishing observation. If no such read is available, return the assessment now. Do not narrate intermediate reasoning.',
  'budget-plan':
    'After sales, allocate the remainingReads slots before spending one. In the next tool reason briefly name the source to read now and the provisional source for any remaining slot. After each receipt revise that choice: spend the last read testing a specific independent explanation suggested by the new records, not a generic checklist. Call only the next tool; do not narrate intermediate reasoning.',
} as const;
export type ReadPrompt = keyof typeof readInstructions;
const ReadInput = z.strictObject({ reason: z.string().trim().min(1).max(240) });
export type Assignment = {
  objective: string;
  scope: Scope;
  observations: Observation[];
  spike: ReturnType<typeof calculateSpike> | null;
  remainingReads: number;
  reconciliation?: Reconciliation;
};
const descriptions: { [K in Source]: string } = {
  read_sales:
    'Daily units, unit prices, revenue, and channel. Required first; also calculates the maximum daily increase.',
  read_promotions:
    'Daily campaign records, discount percentages, and audience. An empty available result means no recorded campaign.',
  read_inventory:
    'Daily closing inventory, deliveries, and stockout hours. Distinguish availability recovery from increased demand.',
  read_weather:
    'Daily conditions, precipitation in mm, temperature in Celsius, and an explicit historical precipitation reference.',
  read_orders:
    'Individual order rows with order IDs, quantities, and cancellation flags. Check concentration and duplicate identifiers.',
  read_comparison_sales:
    'Daily units for a comparison product in the assigned store. Comparison suitability is not established.',
};

function fail(code: string): never {
  throw new AgentRunnerError(code, 'The investigation could not complete within its policy.');
}
function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) fail('RUN_ABORTED');
}

export function createInvestigator({
  provider,
  data: adapter,
  traceProfile = 'evaluation',
  onTrace,
}: {
  provider: ActorAgentLlmProvider;
  data: DataPort;
  traceProfile?: AgentTraceProfile;
  onTrace?: AgentTraceOptions['onEvent'];
}) {
  const data = boundedDataPort(adapter);
  let serial = 0;
  return {
    start(
      scopeInput: Scope,
      {
        strategy = 'adaptive',
        maxReads = 6,
        signal = new AbortController().signal,
        runId = `investigation-${++serial}`,
        gated = false,
        readPrompt = 'standard',
        synthesisPrompt,
      }: {
        strategy?: Strategy;
        maxReads?: number;
        signal?: AbortSignal;
        runId?: string;
        gated?: boolean;
        readPrompt?: ReadPrompt;
        synthesisPrompt?: SynthesisPrompt;
      } = {}
    ) {
      const journal = createRunObservations<Source, Observation>();
      let session: AgentRunHandle<Assessment> | undefined;
      let synthesisOnlyReason: ReturnType<typeof synthesisReason>;
      const remainingReads = () => maxReads - journal.countAttempts();
      const readSnapshot = () => ({
        observations: journal.observations,
        attemptedReads: journal.countAttempts(),
        hostReads: journal.countAttempts('host'),
        modelCalls: session?.readCounts().modelCalls ?? 0,
        synthesisOnlyReason,
      });
      const result = (async () => {
        checkAbort(signal);
        const scope = Object.freeze(Scope.parse(scopeInput));
        if (!strategies.includes(strategy)) fail('INVALID_STRATEGY');
        if ((gated && strategy !== 'hybrid') || !Object.hasOwn(readInstructions, readPrompt))
          fail('INVALID_EXPERIMENT_OPTION');
        if (
          synthesisPrompt !== undefined &&
          (!synthesisPrompts.includes(synthesisPrompt) ||
            strategy !== 'fixed' ||
            maxReads !== synthesisSources.length ||
            readPrompt !== 'standard')
        )
          fail('INVALID_EXPERIMENT_OPTION');
        if (!Number.isSafeInteger(maxReads) || maxReads < 2 || maxReads > 6) {
          fail('INVALID_READ_BUDGET');
        }
        const authorize = (source: Source) => {
          if (journal.hasAttempted(source)) fail('REPEATED_READ');
          if (
            source !== 'read_sales' &&
            !journal.observations.some((o) => o.source === 'read_sales')
          ) {
            fail('SALES_REQUIRED');
          }
          if (remainingReads() <= 0) fail('READ_BUDGET_EXHAUSTED');
        };
        const read = async (source: Source, readSignal: AbortSignal, origin: 'host' | 'model') => {
          checkAbort(signal);
          checkAbort(readSignal);
          authorize(source);
          const accept = journal.attempt(source, origin);
          const raw = await data(source, scope, readSignal);
          checkAbort(signal);
          checkAbort(readSignal);
          let packet: Observation;
          try {
            packet = validatePacket(raw, source, scope);
          } catch {
            return fail('INVALID_EVIDENCE');
          }
          if (source === 'read_sales') {
            const spike = calculateSpike([packet]);
            if (spike.status !== 'found') fail(spike.code);
          }
          accept(packet);
          return {
            evidence: packet,
            spike: calculateSpike(journal.observations),
            remainingReads: remainingReads(),
          };
        };
        const hybrid = strategy === 'hybrid';
        if (hybrid) {
          for (const source of ['read_sales', 'read_orders'] as const) {
            await read(source, signal, 'host');
          }
        } else if (strategy !== 'adaptive') {
          while (remainingReads() > 0) {
            const source =
              strategy === 'fixed'
                ? (synthesisPrompt ? synthesisSources : sources).find(
                    (source) => !journal.hasAttempted(source)
                  )
                : nextSource(journal.observations);
            if (!source) break;
            await read(source, signal, 'host');
          }
        }
        const initial = journal.observations;
        const reconciliation = hybrid ? reconcile(initial) : undefined;
        synthesisOnlyReason = gated && reconciliation ? synthesisReason(reconciliation) : undefined;
        const modelReadBudget =
          !synthesisOnlyReason && (strategy === 'adaptive' || hybrid) ? remainingReads() : 0;
        const tools =
          modelReadBudget > 0
            ? sources
                .filter((source) => !journal.hasAttempted(source))
                .map((source) =>
                  defineTool({
                    name: source,
                    description: `${descriptions[source]} Pass only a reason. The host supplies the assigned product, store, and full date range. Read once. Unavailable is unknown, not evidence of absence.`,
                    input: ReadInput,
                    output: z.strictObject({
                      evidence: Packet,
                      spike: z.unknown(),
                      remainingReads: z.number().int().nonnegative(),
                    }),
                    check() {
                      authorize(source);
                    },
                    execute(_input, _task: Assignment, context) {
                      return read(source, context.signal, 'model');
                    },
                  })
                )
            : [];
        const output = structured(Assessment, {
          check: (assessment) => checkAssessment(assessment, journal.observations),
        });
        const spec = {
          purpose: 'retail-spike-investigation' as const,
          systemPrompt: investigationSystemPrompt(
            strategy === 'adaptive' || strategy === 'hybrid'
              ? { mode: strategy, readInstruction: readInstructions[readPrompt] }
              : { mode: 'synthesize', oneShot: synthesisPrompt === 'one-shot' }
          ),
          tools: tools.map((t) => t.declaration),
          output,
        };
        const methodVersion = synthesisPrompt || hybrid ? 2 : strategy === 'adaptive' ? 4 : 3;
        const agent = createAgent({
          spec,
          validator: { id: 'retail-investigation-citations', revision: '3' },
          provider,
          grants: tools.map((t) => t.declaration.name),
          tools: tools.map((t) => t.handler),
          limits: {
            runTimeoutMs: 120_000,
            askTimeoutMs: 125_000,
            providerTimeoutMs: 30_000,
            toolTimeoutMs: 2000,
            maxModelTurns: modelReadBudget + 1,
            maxToolAttempts: modelReadBudget,
            maxToolCallsPerBatch: 1,
            maxPayloadBytes: 1024 * 1024,
          },
          trace:
            traceProfile === 'off'
              ? { profile: 'off' }
              : {
                  profile: traceProfile,
                  onEvent: onTrace,
                  methodRevision: synthesisPrompt
                    ? `retail-synthesis-v${methodVersion}-${synthesisPrompt}`
                    : `retail-investigation-v${methodVersion}-${strategy}${gated ? '-gate1' : ''}${readPrompt === 'standard' ? '' : `-${readPrompt}1`}`,
                  createRunId: () => runId,
                },
        });
        const task: Assignment = {
          objective:
            'Assess which explanations the records support for the largest daily sales increase in the assigned scope.',
          scope,
          observations: hybrid ? [] : initial,
          spike: !hybrid && initial.length ? calculateSpike(initial) : null,
          ...(reconciliation ? { reconciliation } : {}),
          remainingReads: remainingReads(),
        };
        session = agent.start(
          { ...task, signal },
          { assignmentId: runId, revision: methodVersion }
        );
        const assessment = await session.result;
        checkAbort(signal);
        const { observations, attemptedReads, modelCalls } = readSnapshot();
        const spike = calculateSpike(observations);
        if (spike.status !== 'found') return fail('SPIKE_REQUIRED');
        return {
          facts: { scope, spike: spike.increase },
          assessment,
          observations,
          strategy,
          attemptedReads,
          completedReads: observations.length,
          modelCalls,
          metrics: session.readTrace()?.metrics,
        };
      })();
      return { result, readSnapshot, readTrace: () => session?.readTrace() };
    },
  };
}
