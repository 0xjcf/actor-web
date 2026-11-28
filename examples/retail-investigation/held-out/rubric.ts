import { z } from 'zod';
import {
  Assessment,
  calculateSpike,
  checkAssessment,
  hasRecoveryEvidence,
  hasWeatherAssociationEvidence,
  Packet,
  recordsOf,
  type Source,
} from '../evidence.js';
import {
  type HeldOutCaseId,
  heldOutCaseIds,
  heldOutCases,
  heldOutCorpusId,
  heldOutCorpusRevision,
} from './v1/corpus.js';

const Usage = z.strictObject({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});
export type HeldOutUsage = z.infer<typeof Usage>;

const Pricing = z.strictObject({
  currency: z.literal('USD'),
  inputUsdPerMillion: z.number().nonnegative(),
  outputUsdPerMillion: z.number().nonnegative(),
});
export type HeldOutPricing = z.infer<typeof Pricing>;

const Attempt = z.strictObject({
  attemptId: z.string().min(1),
  caseId: z.enum(heldOutCaseIds),
  model: z.strictObject({
    provider: z.string().min(1),
    model: z.string().min(1),
  }),
  promptRevision: z.string().min(1),
  calls: z.number().int().nonnegative(),
  usage: Usage.nullable(),
  latencyMs: z.number().int().nonnegative(),
  outcome: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('rejected'), code: z.string().min(1) }),
    z.strictObject({
      status: z.literal('accepted'),
      assessment: z.unknown(),
      observations: z.array(z.unknown()),
    }),
  ]),
});
export type HeldOutAttempt = z.infer<typeof Attempt>;

export const HeldOutCapture = z.strictObject({
  schemaVersion: z.literal(1),
  corpus: z.strictObject({
    id: z.literal(heldOutCorpusId),
    revision: z.literal(heldOutCorpusRevision),
  }),
  pricing: Pricing.nullable(),
  attempts: z.array(Attempt),
});
export type HeldOutCapture = z.infer<typeof HeldOutCapture>;

export type ScoreFailure = { ok: false; code: string; message: string };

export type ScoreRate = { passed: number; denominator: number };

export type AttemptScore = {
  attemptId: string;
  caseId: HeldOutCaseId;
  model: { provider: string; model: string };
  promptRevision: string;
  calls: number;
  usage: HeldOutUsage | null;
  latencyMs: number;
  rejected: boolean;
  abstained: boolean;
  contractValid: boolean;
  claimsSupported: boolean;
  taskSuccess: boolean;
  unsupportedClaims: string[];
};

export type HeldOutScorecard = {
  schemaVersion: 1;
  corpus: { id: string; revision: string };
  limitations: string[];
  denominator: {
    attempts: number;
    rejects: number;
    abstentions: number;
    note: 'Rejects and abstentions remain in every score denominator.';
  };
  scores: {
    contractValidity: ScoreRate;
    claimSupport: ScoreRate;
    taskSuccess: ScoreRate;
  };
  recorded: {
    models: { provider: string; model: string }[];
    promptRevisions: string[];
    calls: number;
    usage:
      | { status: 'complete'; inputTokens: number; outputTokens: number }
      | {
          status: 'incomplete';
          reportedAttempts: number;
          inputTokens: number;
          outputTokens: number;
        };
    latencyMs: { total: number; attempts: number };
  };
  pricing: { status: 'absent' } | ({ status: 'present' } & HeldOutPricing);
  costPerSuccessfulTask:
    | {
        status: 'reported';
        currency: 'USD';
        successfulTasks: number;
        totalMicroUsd: number;
        perSuccessfulTaskMicroUsd: number;
        remainderMicroUsd: number;
      }
    | {
        status: 'unavailable';
        reasons: (
          | 'pricing-unavailable'
          | 'pricing-not-integral'
          | 'usage-incomplete'
          | 'no-successful-tasks'
        )[];
      };
  attempts: AttemptScore[];
};

const limitations = [
  'Held-out labels are independent of prompts and scripted strategy choices.',
  'Replay scores captured outputs only. It does not call a model or run a strategy.',
  'Contract validity, claim support, and task success are separate rates over every attempt.',
  'Rejects and abstentions stay in each denominator. Abstention is task success only when the label requires it.',
  'Claim support checks finding kinds against observed records. Prose is not scored.',
  'Cost per successful task is reported only when every attempt has usage and integral USD-per-million pricing is supplied.',
  'A scripted score or a small captured pilot is not broad model-quality evidence.',
];

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
    .join('; ');
}

export function parseHeldOutCapture(
  raw: unknown
): { ok: true; capture: HeldOutCapture } | ScoreFailure {
  const parsed = HeldOutCapture.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_CAPTURE', message: formatIssues(parsed.error) };
  }
  return { ok: true, capture: parsed.data };
}

function sameJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function packetOf(observations: readonly Packet[], source: Source): Packet | undefined {
  return observations.find((packet) => packet.source === source);
}

/** Kind-level entailment from observed records. Not a scripted next-read policy. */
export function findingIsSupported(
  finding: Assessment['findings'][number],
  observations: readonly Packet[]
): boolean {
  const spike = calculateSpike(observations);
  if (spike.status !== 'found') return false;
  const date = spike.increase.date;
  const cites = (source: Source) => finding.evidence.includes(source);
  if (finding.kind === 'promotion') {
    const sales = recordsOf(observations, 'read_sales');
    const price = sales.find((row) => row.date === date)?.unitPrice;
    return (
      cites('read_sales') &&
      cites('read_promotions') &&
      recordsOf(observations, 'read_promotions').some(
        (row) => row.date === date && row.discountPercent > 0
      ) &&
      price !== undefined &&
      sales.some((row) => row.date < date && row.unitPrice > price)
    );
  }
  if (finding.kind === 'weather-association') {
    return cites('read_weather') && hasWeatherAssociationEvidence(observations, date);
  }
  if (finding.kind === 'availability-recovery') {
    return cites('read_inventory') && hasRecoveryEvidence(observations, date);
  }
  const orders = recordsOf(observations, 'read_orders').filter(
    (row) => row.date === date && !row.cancelled
  );
  const duplicated = new Set(orders.map((row) => row.orderId)).size < orders.length;
  if (finding.kind === 'duplicate-records') return cites('read_orders') && duplicated;
  const spikeUnits = recordsOf(observations, 'read_sales').find((row) => row.date === date)?.units;
  return (
    cites('read_orders') &&
    !duplicated &&
    spikeUnits !== undefined &&
    orders.some((row) => row.units > spikeUnits / 2)
  );
}

function parsedObservations(
  raw: readonly unknown[]
): { ok: true; observations: Packet[] } | { ok: false } {
  const observations: Packet[] = [];
  for (const item of raw) {
    const parsed = Packet.safeParse(item);
    if (!parsed.success) return { ok: false };
    observations.push(parsed.data);
  }
  return { ok: true, observations };
}

function faithful(caseId: HeldOutCaseId, observations: readonly Packet[]): boolean {
  const seen = new Set<Source>();
  return observations.every((observation) => {
    if (seen.has(observation.source)) return false;
    seen.add(observation.source);
    const expected = packetOf(heldOutCases[caseId].packets, observation.source);
    return expected !== undefined && sameJson(observation, expected);
  });
}

function scoreAttempt(attempt: HeldOutAttempt): AttemptScore {
  const rejected = attempt.outcome.status === 'rejected';
  const base = {
    attemptId: attempt.attemptId,
    caseId: attempt.caseId,
    model: attempt.model,
    promptRevision: attempt.promptRevision,
    calls: attempt.calls,
    usage: attempt.usage,
    latencyMs: attempt.latencyMs,
    rejected,
    abstained: false,
    contractValid: false,
    claimsSupported: false,
    taskSuccess: false,
    unsupportedClaims: [] as string[],
  };
  if (attempt.outcome.status === 'rejected') return base;
  const assessment = Assessment.safeParse(attempt.outcome.assessment);
  const observations = parsedObservations(attempt.outcome.observations);
  if (!assessment.success || !observations.ok) return base;
  const label = heldOutCases[attempt.caseId].label;
  const kinds = assessment.data.findings.map((finding) => finding.kind);
  const unsupported = assessment.data.findings
    .filter((finding) => !findingIsSupported(finding, observations.observations))
    .map((finding) => finding.kind);
  const abstained = assessment.data.status === 'insufficient-evidence';
  return {
    ...base,
    abstained,
    contractValid:
      faithful(attempt.caseId, observations.observations) &&
      checkAssessment(assessment.data, observations.observations) === undefined,
    claimsSupported: unsupported.length === 0,
    taskSuccess:
      assessment.data.status === label.status &&
      canonicalJson([...kinds].sort()) === canonicalJson([...label.kinds].sort()),
    unsupportedClaims: unsupported,
  };
}

function integralPrice(pricing: HeldOutPricing): boolean {
  return (
    Number.isSafeInteger(pricing.inputUsdPerMillion) &&
    Number.isSafeInteger(pricing.outputUsdPerMillion)
  );
}

function costFor(
  attempts: readonly AttemptScore[],
  pricing: HeldOutPricing | null,
  successfulTasks: number
): HeldOutScorecard['costPerSuccessfulTask'] {
  const reasons: Extract<
    HeldOutScorecard['costPerSuccessfulTask'],
    { status: 'unavailable' }
  >['reasons'] = [];
  if (!pricing) reasons.push('pricing-unavailable');
  else if (!integralPrice(pricing)) reasons.push('pricing-not-integral');
  if (attempts.some((attempt) => attempt.usage === null)) reasons.push('usage-incomplete');
  if (successfulTasks === 0) reasons.push('no-successful-tasks');
  if (reasons.length > 0 || !pricing) return { status: 'unavailable', reasons };
  let totalMicroUsd = 0;
  for (const attempt of attempts) {
    if (!attempt.usage) return { status: 'unavailable', reasons: ['usage-incomplete'] };
    const next =
      totalMicroUsd +
      attempt.usage.inputTokens * pricing.inputUsdPerMillion +
      attempt.usage.outputTokens * pricing.outputUsdPerMillion;
    if (!Number.isSafeInteger(next)) {
      return { status: 'unavailable', reasons: ['usage-incomplete'] };
    }
    totalMicroUsd = next;
  }
  return {
    status: 'reported',
    currency: 'USD',
    successfulTasks,
    totalMicroUsd,
    perSuccessfulTaskMicroUsd: Math.floor(totalMicroUsd / successfulTasks),
    remainderMicroUsd: totalMicroUsd % successfulTasks,
  };
}

export function scoreHeldOutCapture(
  capture: HeldOutCapture,
  pricing: HeldOutPricing | null = capture.pricing
): { ok: true; scorecard: HeldOutScorecard } | ScoreFailure {
  if (capture.corpus.id !== heldOutCorpusId || capture.corpus.revision !== heldOutCorpusRevision) {
    return {
      ok: false,
      code: 'CORPUS_MISMATCH',
      message: `Expected ${heldOutCorpusId}@${heldOutCorpusRevision}.`,
    };
  }
  const attempts = capture.attempts.map(scoreAttempt);
  const denominator = attempts.length;
  const rate = (passed: number): ScoreRate => ({ passed, denominator });
  const reported = attempts.filter((attempt) => attempt.usage !== null);
  const inputTokens = reported.reduce((sum, attempt) => sum + (attempt.usage?.inputTokens ?? 0), 0);
  const outputTokens = reported.reduce(
    (sum, attempt) => sum + (attempt.usage?.outputTokens ?? 0),
    0
  );
  const models = [
    ...new Map(
      attempts.map((attempt) => [
        `${attempt.model.provider}\u0000${attempt.model.model}`,
        attempt.model,
      ])
    ).values(),
  ].sort((left, right) =>
    `${left.provider}/${left.model}`.localeCompare(`${right.provider}/${right.model}`)
  );
  return {
    ok: true,
    scorecard: {
      schemaVersion: 1,
      corpus: { id: capture.corpus.id, revision: capture.corpus.revision },
      limitations,
      denominator: {
        attempts: denominator,
        rejects: attempts.filter((attempt) => attempt.rejected).length,
        abstentions: attempts.filter((attempt) => attempt.abstained).length,
        note: 'Rejects and abstentions remain in every score denominator.',
      },
      scores: {
        contractValidity: rate(attempts.filter((attempt) => attempt.contractValid).length),
        claimSupport: rate(attempts.filter((attempt) => attempt.claimsSupported).length),
        taskSuccess: rate(attempts.filter((attempt) => attempt.taskSuccess).length),
      },
      recorded: {
        models,
        promptRevisions: [...new Set(attempts.map((attempt) => attempt.promptRevision))].sort(),
        calls: attempts.reduce((sum, attempt) => sum + attempt.calls, 0),
        usage:
          reported.length === attempts.length
            ? { status: 'complete', inputTokens, outputTokens }
            : {
                status: 'incomplete',
                reportedAttempts: reported.length,
                inputTokens,
                outputTokens,
              },
        latencyMs: {
          total: attempts.reduce((sum, attempt) => sum + attempt.latencyMs, 0),
          attempts: denominator,
        },
      },
      pricing: pricing ? { status: 'present', ...pricing } : { status: 'absent' },
      costPerSuccessfulTask: costFor(
        attempts,
        pricing,
        attempts.filter((attempt) => attempt.taskSuccess).length
      ),
      attempts,
    },
  };
}

export function scorecardInvariantError(
  scorecard: HeldOutScorecard,
  capture: HeldOutCapture
): string | undefined {
  const attempts = scorecard.denominator.attempts;
  if (attempts !== capture.attempts.length) return 'Denominator dropped attempts.';
  for (const rate of Object.values(scorecard.scores)) {
    if (rate.denominator !== attempts) return 'A score excluded attempts from its denominator.';
    if (rate.passed > attempts) return 'A score counted more passes than attempts.';
  }
  if (
    scorecard.denominator.rejects +
      scorecard.attempts.filter((attempt) => !attempt.rejected).length !==
    attempts
  ) {
    return 'Reject count does not partition attempts.';
  }
  if (
    scorecard.denominator.abstentions !==
    scorecard.attempts.filter((attempt) => attempt.abstained).length
  ) {
    return 'Abstention count does not match scored attempts.';
  }
  if (
    scorecard.scores.taskSuccess.passed >
    scorecard.attempts.filter((attempt) => !attempt.rejected).length
  ) {
    return 'Task success counted a rejected attempt.';
  }
  if (
    scorecard.recorded.calls !== scorecard.attempts.reduce((sum, attempt) => sum + attempt.calls, 0)
  ) {
    return 'Recorded calls do not match attempts.';
  }
  if (
    scorecard.recorded.latencyMs.total !==
      scorecard.attempts.reduce((sum, attempt) => sum + attempt.latencyMs, 0) ||
    scorecard.recorded.latencyMs.attempts !== attempts
  ) {
    return 'Recorded latency does not include every attempt.';
  }
  if (scorecard.attempts.some((attempt) => attempt.promptRevision.length === 0)) {
    return 'Prompt revision was not recorded.';
  }
  const usageMissing = scorecard.attempts.some((attempt) => attempt.usage === null);
  if (usageMissing && scorecard.recorded.usage.status !== 'incomplete') {
    return 'Missing usage was treated as complete.';
  }
  if (
    scorecard.pricing.status === 'absent' &&
    scorecard.costPerSuccessfulTask.status !== 'unavailable'
  ) {
    return 'Cost was reported without pricing.';
  }
  if (
    scorecard.costPerSuccessfulTask.status === 'reported' &&
    (usageMissing ||
      scorecard.pricing.status !== 'present' ||
      scorecard.scores.taskSuccess.passed === 0)
  ) {
    return 'Cost per successful task requires usage, pricing, and a successful task.';
  }
  return undefined;
}
