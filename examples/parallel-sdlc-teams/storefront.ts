import {
  ok,
  type PinnedDefinition,
  type ReleaseTicket,
  type Result,
  type Role,
  refuse,
} from './definitions.js';
import type { StageTurn } from './stage-sessions.js';
import type { ReleaseFact } from './stages.js';
import { isRecord, parseModelReview, type ReviewTask } from './storefront-host-contract.js';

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

export async function runStorefront(
  { step }: StageTurn,
  ticket: ReleaseTicket,
  reviewer: PinnedDefinition,
  candidateId: string,
  broken: boolean,
  options: StorefrontOptions
) {
  const binding = { taskId: ticket.id, taskRevision: ticket.revision, candidateId };
  const fact = (kind: Role, summary: string): ReleaseFact => ({
    ...binding,
    scenario: 'storefront',
    kind,
    summary,
  });
  const plan = await step(
    'plan',
    () => ticket.acceptance,
    (criteria) => ok(fact('plan', criteria))
  );
  if (!plan.ok) return plan;
  const build = await step(
    'build',
    () => selectCandidate(ticket, broken),
    (candidate) => ok({ ...fact('build', `Candidate: ${JSON.stringify(candidate)}`), candidate })
  );
  if (!build.ok) return build;
  const test = await step(
    'test',
    () => exerciseCandidate(build.value.candidate, options.onlyDoubleClick),
    (checks) => {
      const summary = checks.map(({ id, observations }) => `${id}: ${observations}`).join('\n');
      return checks.every((check) => check.passed)
        ? ok({ ...fact('test', summary), checks })
        : refuse(`CHECK_FAILED · ${summary}`);
    }
  );
  if (!test.ok) return test;
  const request: ReviewTask = {
    ...binding,
    taskRequest: `${ticket.request} ${plan.value.summary}`,
    instruction: reviewer.instruction,
    checks: test.value.checks.map(({ id, observations }) => ({ id, observations })),
    ...(reviewer.evidenceGrants.includes('read_candidate') && {
      candidate: JSON.stringify(build.value.candidate),
    }),
  };
  const review = await step(
    'review',
    () => options.review(structuredClone(request)),
    (result) => {
      if (!result.ok) return result;
      const wire = result.value;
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
        const validated = parseModelReview(JSON.stringify(output), request);
        return ok({
          ...fact(
            'review',
            `${model} · ${callId} · ${elapsedMs} ms · ${validated.decision}: ${validated.reason} [${validated.citations.join(', ')}]`
          ),
          review: validated,
          model,
          callId,
          elapsedMs,
        });
      } catch (error) {
        return refuse(error instanceof Error ? error.message : 'REVIEW_OUTPUT_INVALID');
      }
    },
    35_000
  );
  if (!review.ok) return review;
  if (review.value.review.decision === 'hold') return refuse('REVIEW_HELD');
  return step(
    'document',
    () => `${ticket.request} Verified by ${review.value.review.citations.join(', ')}.`,
    (summary) => ok(fact('document', summary))
  );
}
