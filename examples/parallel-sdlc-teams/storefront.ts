import {
  ok,
  type PinnedDefinition,
  type ReleaseTicket,
  type Result,
  type Role,
  refuse,
} from './definitions.js';
import type { CandidateBinding, ReviewAdvice, StageFact } from './stages.js';
import {
  type Attempt,
  isRecord,
  type ModelReview,
  parseModelReview,
  type ReviewTask,
} from './storefront-host-contract.js';

export const tickets = [
  {
    scenario: 'storefront',
    id: 'checkout',
    revision: 4,
    request: 'Prevent duplicate orders when a customer retries checkout after losing confirmation.',
    acceptance:
      'After the order is recorded but its confirmation is lost, retrying the same submission must return the original order ID and leave exactly one order.',
  },
  {
    scenario: 'storefront',
    id: 'profile',
    revision: 2,
    request: 'Keep a delayed save response from reverting a newer profile edit.',
    acceptance:
      'With two saves in flight and the newer acknowledgment delivered first, the final screen must retain the newer name and saved status.',
  },
] as const satisfies readonly ReleaseTicket[];

export const releaseInstructions: Record<Role, string> = {
  plan: 'Record the ticket acceptance criteria.',
  build: 'Select the versioned candidate for the ticket.',
  test: 'Exercise the candidate and record the observed state.',
  review: 'Judge the tested candidate against the ticket using only the supplied evidence.',
  document: 'Write the release note only after validated approval.',
};

type Candidate =
  | { feature: 'checkout'; revision: 1 | 2; deduplicateBy: 'request' | 'submission' }
  | { feature: 'profile'; revision: 2; ignoreOlderResponses: true };
type Observation = { id: string; observations: string; passed: boolean };
export type ReleaseFact = CandidateBinding & { scenario: 'storefront'; summary: string } & (
    | { kind: 'plan' | 'document' }
    | { kind: 'build'; candidate: Candidate }
    | { kind: 'test'; checks: Observation[] }
    | ({ kind: 'review'; review: ModelReview } & Attempt)
  );
export type StorefrontOptions = {
  review: (task: ReviewTask) => Promise<Result<unknown>>;
  onlyDoubleClick: boolean;
};

function selectCandidate(ticket: ReleaseTicket, broken: boolean): Candidate {
  return ticket.id === 'profile'
    ? { feature: 'profile', revision: 2, ignoreOlderResponses: true }
    : broken
      ? { feature: 'checkout', revision: 1, deduplicateBy: 'request' }
      : { feature: 'checkout', revision: 2, deduplicateBy: 'submission' };
}

function exerciseCheckout(
  candidate: Extract<Candidate, { feature: 'checkout' }>,
  retry: boolean
): Observation {
  const orders = new Map<string, string>();
  const attempts: { request: string; submission: string }[] = [];
  function submit(request: string, submission: string) {
    attempts.push({ request, submission });
    const key = candidate.deduplicateBy === 'submission' ? submission : request;
    if (!orders.has(key)) orders.set(key, `order-${orders.size + 1}`);
    return orders.get(key);
  }
  const first = submit('req-1', 'basket-7');
  // The first response is not used by the retry; the only shared input is the submission.
  const second = submit(retry ? 'req-2' : 'req-1', 'basket-7');
  return {
    id: retry ? 'lost-confirmation-retry' : 'double-click',
    observations: `${retry ? 'First confirmation dropped; client retries with new request ID' : 'Two clicks submitted the same request ID'}. Attempts (request / submission): ${attempts.map((a) => `${a.request} / ${a.submission}`).join(', ')}. Server order IDs: ${first}, ${second}. Stored orders: ${orders.size}.`,
    passed: first === second && orders.size === 1,
  };
}

function exerciseProfile(candidate: Extract<Candidate, { feature: 'profile' }>): Observation {
  const screen = { revision: 0, name: '', status: 'idle' };
  function save(name: string) {
    const revision = ++screen.revision;
    screen.name = name;
    screen.status = 'saving';
    return {
      revision,
      acknowledge() {
        if (candidate.ignoreOlderResponses && screen.revision !== revision) return;
        screen.name = name;
        screen.status = 'saved';
      },
    };
  }
  const first = save('Alex');
  const latest = save('Alex Rivera');
  latest.acknowledge();
  first.acknowledge();
  return {
    id: 'out-of-order-save',
    observations: `Requests: ${first.revision} (Alex), ${latest.revision} (Alex Rivera). Response order: ${latest.revision}, ${first.revision}. Final screen: ${screen.name}; status: ${screen.status}.`,
    passed: screen.name === 'Alex Rivera' && screen.status === 'saved',
  };
}

export function exerciseCandidate(candidate: Candidate, onlyDoubleClick: boolean): Observation[] {
  if (candidate.feature === 'profile') return [exerciseProfile(candidate)];
  return [
    exerciseCheckout(candidate, false),
    ...(onlyDoubleClick ? [] : [exerciseCheckout(candidate, true)]),
  ];
}

export async function storefrontStage(
  role: Role,
  facts: StageFact[],
  ticket: ReleaseTicket,
  reviewer: PinnedDefinition,
  candidateId: string,
  broken: boolean,
  options: StorefrontOptions
): Promise<Result<ReleaseFact | ReviewAdvice>> {
  const binding = { taskId: ticket.id, taskRevision: ticket.revision, candidateId };
  const release = { ...binding, scenario: 'storefront' } as const;
  const [plan, build, test, review] = facts.filter((fact) => 'scenario' in fact);
  if (role === 'plan') return ok({ ...release, kind: role, summary: ticket.acceptance });
  if (plan?.kind !== 'plan') return refuse('PLAN_REQUIRED');
  if (role === 'build') {
    const candidate = selectCandidate(ticket, broken);
    return ok({
      ...release,
      kind: role,
      summary: `Candidate: ${JSON.stringify(candidate)}`,
      candidate,
    });
  }
  if (build?.kind !== 'build') return refuse('CANDIDATE_REQUIRED');
  if (role === 'test') {
    const checks = exerciseCandidate(build.candidate, options.onlyDoubleClick);
    const summary = checks.map(({ id, observations }) => `${id}: ${observations}`).join('\n');
    return ok({ ...release, kind: role, summary, checks });
  }
  if (test?.kind !== 'test') return refuse('CHECK_REQUIRED');
  if (role === 'document') {
    if (review?.kind !== 'review' || review.review.decision !== 'approve')
      return refuse('REVIEW_HELD');
    return ok({
      ...release,
      kind: role,
      summary: `${ticket.request} Verified by ${review.review.citations.join(', ')}.`,
    });
  }
  const request: ReviewTask = {
    ...binding,
    taskRequest: `${ticket.request} ${plan.summary}`,
    instruction: reviewer.instruction,
    checks: test.checks.map(({ id, observations }) => ({ id, observations })),
    ...(reviewer.evidenceGrants.includes('read_candidate') && {
      candidate: JSON.stringify(build.candidate),
    }),
  };
  const result = await options.review(structuredClone(request));
  return result.ok ? ok({ type: 'REVIEW_ADVICE', receipt: result.value }) : result;
}

export function acceptStorefrontReview(
  ticket: ReleaseTicket,
  candidateId: string,
  check: StageFact | undefined,
  wire: unknown
): Result<ReleaseFact> {
  if (check?.kind !== 'test' || !('scenario' in check)) return refuse('CHECK_REQUIRED');
  const binding = { taskId: ticket.id, taskRevision: ticket.revision, candidateId };
  if (!isRecord(wire)) return refuse('REVIEW_OUTPUT_INVALID');
  const { model, callId, elapsedMs, ...output } = wire;
  if (
    typeof model !== 'string' ||
    !model ||
    typeof callId !== 'string' ||
    !callId ||
    typeof elapsedMs !== 'number' ||
    !Number.isFinite(elapsedMs) ||
    elapsedMs < 0
  )
    return refuse('REVIEW_ATTEMPT_MISSING');
  try {
    const validated = parseModelReview(JSON.stringify(output), {
      ...binding,
      checks: check.checks,
    });
    return ok({
      ...binding,
      scenario: 'storefront',
      kind: 'review',
      summary: `${model} · ${callId} · ${elapsedMs} ms · ${validated.decision}: ${validated.reason} [${validated.citations.join(', ')}]`,
      review: validated,
      model,
      callId,
      elapsedMs,
    });
  } catch (error) {
    return refuse(error instanceof Error ? error.message : 'REVIEW_OUTPUT_INVALID');
  }
}
