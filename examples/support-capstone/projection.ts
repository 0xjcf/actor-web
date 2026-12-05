import type { ApprovalRecord } from './approval.js';
import type { OutcomeRecord } from './outcome.js';
import type { PolicyReview } from './policy-review.js';
import type { Store } from './types.js';

export type OperatorProjection = {
  readonly kind: 'operator-projection';
  readonly redacted: true;
  readonly reviewId: string | null;
  readonly ticketId: string;
  readonly store: Store | null;
  readonly ingress: 'admitted' | 'refused';
  readonly review: 'not-run' | 'recommended' | 'blocked' | 'abstained' | 'rejected';
  readonly approval: 'absent' | 'pending' | 'approved' | 'declined';
  readonly dispatch:
    | 'not-started'
    | 'awaiting-receipt'
    | 'unknown'
    | 'settled'
    | 'refused'
    | 'provider-degraded';
  readonly writes: number;
  readonly providerRefPresent: boolean;
  readonly amountCents: number | null;
  readonly decidedBy: string | null;
  readonly action: string;
};

const traceStatuses = [
  'admitted',
  'unauthenticated',
  'invalid-request',
  'recommended',
  'blocked',
  'abstained',
  'rejected',
  'pending',
  'approved',
  'declined',
  'already-decided',
  'review-unavailable',
  'invalid-decision',
  'approval-pending',
  'approval-declined',
  'awaiting-receipt',
  'unknown',
  'settled',
  'refused',
  'provider-degraded',
  'existing',
] as const;

export type TraceStatus = (typeof traceStatuses)[number];

export type MetadataEvent = {
  readonly type: 'ingress' | 'review' | 'approval' | 'dispatch' | 'reconcile';
  readonly reviewId: string | null;
  readonly ticketId: string;
  readonly status: TraceStatus;
};

export type MetadataTrace = {
  readonly kind: 'metadata-trace';
  readonly redacted: true;
  readonly events: readonly MetadataEvent[];
};

export function metadataEvent(
  type: MetadataEvent['type'],
  reviewId: string | null,
  ticketId: string,
  status: TraceStatus
): MetadataEvent {
  return { type, reviewId, ticketId, status };
}

export function metadataTrace(events: readonly MetadataEvent[]): MetadataTrace {
  return { kind: 'metadata-trace', redacted: true, events: events.map((event) => ({ ...event })) };
}

export function projectCase(input: {
  readonly ticketId: string;
  readonly ingress: 'admitted' | 'refused';
  readonly review: PolicyReview | null;
  readonly approval: ApprovalRecord | null;
  readonly outcome: OutcomeRecord | null;
  readonly writes: number;
  readonly refusal?: 'unauthenticated' | 'invalid-request' | null;
}): OperatorProjection {
  const approval = input.approval;
  const outcome = input.outcome;
  const dispatch = dispatchOf(outcome);
  return {
    kind: 'operator-projection',
    redacted: true,
    reviewId: approval?.request.reviewId ?? null,
    ticketId: input.ticketId,
    store: approval?.request.store ?? null,
    ingress: input.ingress,
    review: reviewOf(input.review, approval),
    approval: approval?.status ?? 'absent',
    dispatch,
    writes: input.writes,
    providerRefPresent: outcome?.status === 'settled',
    amountCents: approval?.request.amountCents ?? null,
    decidedBy: approval && approval.status !== 'pending' ? approval.decidedBy : null,
    action: actionFor(input.ingress, input.review, approval, outcome, input.refusal ?? null),
  };
}

function reviewOf(
  review: PolicyReview | null,
  approval: ApprovalRecord | null
): OperatorProjection['review'] {
  if (approval) return 'recommended';
  if (!review || review.status === 'recommended') return review ? 'recommended' : 'not-run';
  return review.status;
}

function dispatchOf(outcome: OutcomeRecord | null): OperatorProjection['dispatch'] {
  if (!outcome) return 'not-started';
  if (outcome.status === 'unknown') return 'unknown';
  return outcome.status;
}

function actionFor(
  ingress: 'admitted' | 'refused',
  review: PolicyReview | null,
  approval: ApprovalRecord | null,
  outcome: OutcomeRecord | null,
  refusal: 'unauthenticated' | 'invalid-request' | null
): string {
  if (ingress === 'refused') {
    return refusal === 'invalid-request'
      ? 'Request was rejected. No refund was issued.'
      : 'Request was not authenticated. No refund was issued.';
  }
  if (outcome?.status === 'unknown' || outcome?.status === 'awaiting-receipt') {
    return 'Dispatch timed out. Reconcile the existing attempt. Do not assume failure or issue another write.';
  }
  if (outcome?.status === 'settled')
    return 'Simulated refund already accepted. Do not dispatch again.';
  if (outcome?.status === 'provider-degraded') {
    return 'Provider degraded before any write. No refund was issued.';
  }
  if (outcome?.status === 'refused' || approval?.status === 'declined') {
    return 'Approval was declined. Do not dispatch a refund.';
  }
  if (approval?.status === 'approved') {
    return 'Approval is durable. A dispatch may submit at most one simulated write.';
  }
  if (approval?.status === 'pending') {
    return 'Waiting for a store-scoped refund approver. No refund has been issued.';
  }
  if (review?.status === 'blocked') {
    return 'The order is not eligible for a fee review. No refund was issued.';
  }
  if (review?.status === 'rejected') {
    return 'The policy citation was not accepted. No refund review was opened.';
  }
  if (review?.status === 'abstained') {
    return review.reason === 'not-a-reviewer'
      ? 'This session cannot open a refund review.'
      : 'Ticket unavailable. No refund review was opened.';
  }
  return 'No refund review is open.';
}
