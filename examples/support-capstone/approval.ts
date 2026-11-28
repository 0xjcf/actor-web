import { reviewIdFor } from './ids.js';
import type { PolicyReview } from './policy-review.js';
import type { feeScope, Principal, Route, Store } from './types.js';

export type ApprovalRequest = {
  readonly reviewId: string;
  readonly ticketId: string;
  readonly store: Store;
  readonly route: Route;
  readonly citationId: string;
  readonly scope: typeof feeScope;
  readonly amountCents: number;
  readonly currency: 'USD';
};

export type ApprovalRecord = {
  readonly request: ApprovalRequest;
} & (
  | { readonly status: 'pending' }
  | { readonly status: 'approved' | 'declined'; readonly decidedBy: string }
);

export type ApprovalCommand = {
  readonly reviewId: string;
  readonly decision: string;
};

export type ApprovalRefusal = {
  readonly status: 'refused';
  readonly reason: 'review-unavailable' | 'invalid-decision' | 'already-decided';
};

export function approvalRequestFrom(review: PolicyReview): ApprovalRequest | undefined {
  if (review.status !== 'recommended') return undefined;
  return {
    reviewId: reviewIdFor(review.store, review.ticketId),
    ticketId: review.ticketId,
    store: review.store,
    route: review.route,
    citationId: review.citationId,
    scope: review.scope,
    amountCents: review.amountCents,
    currency: review.currency,
  };
}

export function pendingApproval(request: ApprovalRequest): ApprovalRecord {
  return { status: 'pending', request: { ...request } };
}

/**
 * The host supplies the verified approver separately from the decision command.
 * A frontline rep, operator, or other-store approver cannot record the decision.
 */
export function decideApproval(
  current: ApprovalRecord | null,
  principal: Principal,
  command: ApprovalCommand
): ApprovalRecord | ApprovalRefusal {
  if (
    principal.role !== 'refund-approver' ||
    !current ||
    principal.store !== current.request.store ||
    command.reviewId !== current.request.reviewId
  ) {
    return { status: 'refused', reason: 'review-unavailable' };
  }
  if (command.decision !== 'approve' && command.decision !== 'decline') {
    return { status: 'refused', reason: 'invalid-decision' };
  }
  if (current.status !== 'pending') return { status: 'refused', reason: 'already-decided' };
  return {
    status: command.decision === 'approve' ? 'approved' : 'declined',
    decidedBy: principal.id,
    request: { ...current.request },
  };
}

export function sameApprovalRequest(left: ApprovalRequest, right: ApprovalRequest): boolean {
  return (
    left.reviewId === right.reviewId &&
    left.ticketId === right.ticketId &&
    left.store === right.store &&
    left.route === right.route &&
    left.citationId === right.citationId &&
    left.scope === right.scope &&
    left.amountCents === right.amountCents &&
    left.currency === right.currency
  );
}
