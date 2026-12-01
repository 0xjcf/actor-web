import { resolveLocalGeneration } from '../local-generation/index.js';

const checkoutScope = {
  revision: 4,
  checkIds: ['double-click', 'lost-confirmation-retry'],
  decisiveCheck: 'lost-confirmation-retry',
};
const profileScope = {
  revision: 2,
  checkIds: ['out-of-order-save'],
  decisiveCheck: 'out-of-order-save',
};
const requiredTaskFields = [
  'taskId',
  'taskRevision',
  'candidateId',
  'taskRequest',
  'instruction',
  'checks',
] as const;
const bindingFields = ['taskId', 'taskRevision', 'candidateId'] as const;
const candidateIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-candidate$/;

type Binding = {
  readonly taskId: 'checkout' | 'profile';
  readonly taskRevision: number;
  readonly candidateId: string;
};

export type ReviewTask = Binding & {
  readonly taskRequest: string;
  readonly instruction: string;
  readonly checks: readonly { readonly id: string; readonly observations: string }[];
  readonly candidate?: string;
};

type ModelDecision = {
  readonly decision: 'approve' | 'hold';
  readonly reason: string;
  readonly citations: readonly string[];
};

export type ModelReview = Binding & ModelDecision;
export type Attempt = {
  readonly model: string;
  readonly callId: string;
  readonly elapsedMs: number;
};
type ReviewFailure = Partial<Attempt> & {
  readonly error: { readonly code: string; readonly message: string };
  readonly modelOutput?: ModelDecision;
};

export type ReviewResult =
  | { readonly status: 200; readonly body: Attempt & ModelReview }
  | ReturnType<typeof failure>;

export function failure(
  status: 400 | 403 | 405 | 408 | 413 | 415 | 429 | 502 | 503 | 504,
  code: string,
  message: string,
  attempt?: Attempt,
  modelOutput?: ModelDecision
): { readonly status: typeof status; readonly body: ReviewFailure } {
  return {
    status,
    body: { error: { code, message }, ...attempt, ...(modelOutput && { modelOutput }) },
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

function isText(value: unknown, lengthLimit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= lengthLimit &&
    value.trim().length > 0 &&
    !value.includes('\0')
  );
}

function scopeFor(taskId: Binding['taskId']) {
  return taskId === 'checkout' ? checkoutScope : profileScope;
}

export function bindingOf({ taskId, taskRevision, candidateId }: Binding): Binding {
  return { taskId, taskRevision, candidateId };
}

export function parseReviewTask(value: unknown): ReviewTask | undefined {
  if (!isRecord(value)) return;
  const { taskId, taskRevision, candidateId, taskRequest, instruction, checks, candidate } = value;
  if (taskId !== 'checkout' && taskId !== 'profile') return;
  const scope = scopeFor(taskId);
  if (
    !exactKeys(
      value,
      taskId === 'checkout' ? [...requiredTaskFields, 'candidate'] : requiredTaskFields
    ) ||
    taskRevision !== scope.revision ||
    typeof candidateId !== 'string' ||
    !candidateIdPattern.test(candidateId) ||
    !isText(taskRequest, 1200) ||
    !isText(instruction, 1000) ||
    !Array.isArray(checks) ||
    checks.length === 0 ||
    checks.length > scope.checkIds.length ||
    (taskId === 'checkout' && !isText(candidate, 8000))
  ) {
    return;
  }

  const receipts: { id: string; observations: string }[] = [];
  for (const check of checks as unknown[]) {
    if (!isRecord(check) || !exactKeys(check, ['id', 'observations'])) return;
    const { id, observations } = check;
    if (
      typeof id !== 'string' ||
      !scope.checkIds.includes(id) ||
      receipts.some((receipt) => receipt.id === id) ||
      !isText(observations, 1500)
    ) {
      return;
    }
    receipts.push({ id, observations });
  }
  // Profile's key set has no candidate, and no other source is read to fill it in.
  return {
    taskId,
    taskRevision,
    candidateId,
    taskRequest,
    instruction,
    checks: receipts,
    ...(taskId === 'checkout' && typeof candidate === 'string' && { candidate }),
  };
}

export class ReviewValidationError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly modelOutput?: ModelDecision
  ) {
    super(message);
  }
}

export function parseModelReview(
  raw: string,
  task: Binding & Pick<ReviewTask, 'checks'>
): ModelReview {
  const malformed = new ReviewValidationError(
    'REVIEW_OUTPUT_INVALID',
    'The local model response did not match the review schema.'
  );
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw malformed;
  }
  if (
    !isRecord(value) ||
    !exactKeys(value, [...bindingFields, 'decision', 'reason', 'citations'])
  ) {
    throw malformed;
  }
  const { taskId, taskRevision, candidateId, decision, reason, citations } = value;
  if (
    (taskId !== 'checkout' && taskId !== 'profile') ||
    typeof taskRevision !== 'number' ||
    !Number.isSafeInteger(taskRevision) ||
    typeof candidateId !== 'string' ||
    !candidateIdPattern.test(candidateId) ||
    (decision !== 'approve' && decision !== 'hold') ||
    !isText(reason, 500) ||
    !Array.isArray(citations) ||
    citations.length > 6 ||
    !citations.every(
      (id: unknown): id is string => typeof id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(id)
    )
  ) {
    throw malformed;
  }
  if (
    taskId !== task.taskId ||
    taskRevision !== task.taskRevision ||
    candidateId !== task.candidateId
  ) {
    throw new ReviewValidationError(
      'REVIEW_BINDING_MISMATCH',
      'The local model did not echo the reviewed task, revision, and candidate.'
    );
  }

  const modelOutput: ModelDecision = { decision, reason, citations };
  const supplied = new Set(task.checks.map(({ id }) => id));
  if (new Set(citations).size !== citations.length || citations.some((id) => !supplied.has(id))) {
    throw new ReviewValidationError(
      'REVIEW_CITATIONS_INVALID',
      'Model citations must be unique and refer to supplied checks only.',
      modelOutput
    );
  }
  const scope = scopeFor(taskId);
  if (
    decision === 'approve' &&
    (!scope.checkIds.every((id) => supplied.has(id)) || !citations.includes(scope.decisiveCheck))
  ) {
    throw new ReviewValidationError(
      'REVIEW_COVERAGE_MISSING',
      'Approval requires all expected check receipts and a citation to the decisive check.',
      modelOutput
    );
  }

  // Return the parsed binding from the model, never replacement values from the task.
  return { taskId, taskRevision, candidateId, ...modelOutput };
}

export type ModelConfig = { readonly endpoint: string; readonly model: string };

export function readModelConfig(
  env: Readonly<Record<string, string | undefined>>
): ModelConfig | undefined {
  try {
    // Legacy storefront-only overrides still work, but never borrow a partial pair.
    if (env.SDLC_MODEL_BASE_URL !== undefined || env.SDLC_MODEL !== undefined) {
      if (!env.SDLC_MODEL_BASE_URL || !env.SDLC_MODEL) return;
      return resolveLocalGeneration({
        ACTOR_WEB_LOCAL_BASE_URL: env.SDLC_MODEL_BASE_URL,
        ACTOR_WEB_LOCAL_MODEL: env.SDLC_MODEL,
      });
    }
    return resolveLocalGeneration(env);
  } catch {
    return;
  }
}
