import type { ApprovalRecord } from './approval.js';
import { attemptIdFor } from './ids.js';
import type { Store } from './types.js';

export const refundGuarantee =
  'A dispatch timeout stays unknown until lookup. Reconcile the existing attempt; do not assume failure or issue another write. This is not exactly-once execution.';

export type RefundAttempt = {
  readonly attemptId: string;
  readonly reviewId: string;
  readonly ticketId: string;
  readonly store: Store;
  readonly amountCents: number;
  readonly currency: 'USD';
  readonly adapterGeneration: 1;
};

export type OutcomeRecord =
  | { readonly status: 'awaiting-receipt'; readonly attempt: RefundAttempt }
  | {
      readonly status: 'unknown';
      readonly attempt: RefundAttempt;
      readonly reason: 'dispatch-timeout' | 'receipt-unavailable';
    }
  | { readonly status: 'settled'; readonly attempt: RefundAttempt; readonly providerRef: string }
  | {
      readonly status: 'refused';
      readonly reason: 'approval-declined' | 'review-unavailable';
    }
  | { readonly status: 'provider-degraded'; readonly code: 'PROVIDER_UNAVAILABLE' };

export type Readiness =
  | { readonly status: 'ready' }
  | { readonly status: 'degraded'; readonly code: 'PROVIDER_UNAVAILABLE' };

export type ExecuteFact =
  | { readonly status: 'accepted'; readonly providerRef: string }
  | { readonly status: 'timeout' }
  | { readonly status: 'unavailable' };

export type LookupFact =
  | { readonly status: 'found'; readonly providerRef: string }
  | { readonly status: 'unavailable' };

export type DispatchPlan =
  | { readonly type: 'hold'; readonly outcome: OutcomeRecord }
  | { readonly type: 'refuse'; readonly reason: 'approval-pending' | 'review-unavailable' }
  | { readonly type: 'record'; readonly outcome: OutcomeRecord }
  | { readonly type: 'lookup'; readonly attempt: RefundAttempt }
  | { readonly type: 'execute'; readonly attempt: RefundAttempt };

export function attemptFromApproval(approval: ApprovalRecord): RefundAttempt {
  if (approval.status !== 'approved') throw new Error('Attempt requires an approved review');
  return {
    attemptId: attemptIdFor(approval.request.reviewId),
    reviewId: approval.request.reviewId,
    ticketId: approval.request.ticketId,
    store: approval.request.store,
    amountCents: approval.request.amountCents,
    currency: approval.request.currency,
    adapterGeneration: 1,
  };
}

export function sameAttempt(left: RefundAttempt, right: RefundAttempt): boolean {
  return (
    left.attemptId === right.attemptId &&
    left.reviewId === right.reviewId &&
    left.ticketId === right.ticketId &&
    left.store === right.store &&
    left.amountCents === right.amountCents &&
    left.currency === right.currency &&
    left.adapterGeneration === right.adapterGeneration
  );
}

/**
 * Timeout and a missing receipt are not failed refunds. An in-flight attempt is
 * looked up. Execute is only planned when no attempt has been recorded.
 */
export function planDispatch(
  approval: ApprovalRecord | null,
  outcome: OutcomeRecord | null
): DispatchPlan {
  if (outcome?.status === 'settled' || outcome?.status === 'provider-degraded') {
    return { type: 'hold', outcome };
  }
  if (outcome?.status === 'unknown' || outcome?.status === 'awaiting-receipt') {
    return { type: 'lookup', attempt: outcome.attempt };
  }
  if (outcome?.status === 'refused') return { type: 'hold', outcome };
  if (!approval) return { type: 'refuse', reason: 'review-unavailable' };
  if (approval.status === 'declined') {
    return { type: 'record', outcome: { status: 'refused', reason: 'approval-declined' } };
  }
  if (approval.status !== 'approved') return { type: 'refuse', reason: 'approval-pending' };
  return { type: 'execute', attempt: attemptFromApproval(approval) };
}

export function planReconcile(outcome: OutcomeRecord | null): DispatchPlan {
  if (outcome?.status === 'unknown' || outcome?.status === 'awaiting-receipt') {
    return { type: 'lookup', attempt: outcome.attempt };
  }
  if (outcome) return { type: 'hold', outcome };
  return { type: 'refuse', reason: 'review-unavailable' };
}

export function applyExecute(attempt: RefundAttempt, effect: ExecuteFact): OutcomeRecord {
  if (effect.status === 'accepted') {
    return { status: 'settled', attempt, providerRef: effect.providerRef };
  }
  if (effect.status === 'timeout') {
    return { status: 'unknown', attempt, reason: 'dispatch-timeout' };
  }
  return { status: 'unknown', attempt, reason: 'receipt-unavailable' };
}

export function applyLookup(attempt: RefundAttempt, effect: LookupFact): OutcomeRecord {
  if (effect.status === 'found') {
    return { status: 'settled', attempt, providerRef: effect.providerRef };
  }
  return { status: 'unknown', attempt, reason: 'receipt-unavailable' };
}

export function degradedOutcome(): OutcomeRecord {
  return { status: 'provider-degraded', code: 'PROVIDER_UNAVAILABLE' };
}
