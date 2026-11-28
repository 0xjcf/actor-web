import type { PolicyResult } from './assistant.js';
import type { Principal, Route, Store } from './retrieval.js';

export type ApprovalPrincipal = {
  readonly id: string;
  readonly store: Store;
  readonly role: Principal['role'] | 'refund-approver';
};

type ApprovalRequest = Readonly<{
  reviewId: string;
  ticketId: string;
  store: Store;
  route: Route;
  citationId: string;
  scope: 'expedited-shipping-fee';
  amountCents: number;
  currency: 'USD';
}>;

export type RefundApproval = Readonly<{ request: ApprovalRequest }> &
  (
    | Readonly<{ status: 'pending' }>
    | Readonly<{ status: 'approved' | 'declined'; decidedBy: string }>
  );

type ApprovalCommand = Readonly<{ reviewId: string; decision: 'approve' | 'decline' }>;
type ApprovalRefusal = Readonly<{
  status: 'refused';
  reason: 'review-unavailable' | 'invalid-decision' | 'already-decided';
}>;

/** Host only: open from the actual validated result, never a client-supplied review. */
export function openRefundReview(reviewId: string, result: PolicyResult) {
  if (result.status !== 'recommended') return;
  const { ticketId, store, amountCents } = result.feeReview;
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return;
  const request: ApprovalRequest = Object.freeze({
    reviewId,
    ticketId,
    store,
    route: result.route,
    citationId: result.citation.id,
    scope: 'expedited-shipping-fee',
    amountCents,
    currency: 'USD',
  });
  let approval: RefundApproval = Object.freeze({ status: 'pending', request });
  return {
    read: (): RefundApproval => approval,
    /** The host supplies the verified human principal separately from the decision command. */
    decide(
      principal: ApprovalPrincipal,
      command: ApprovalCommand
    ): RefundApproval | ApprovalRefusal {
      if (
        principal.role !== 'refund-approver' ||
        principal.store !== request.store ||
        command.reviewId !== request.reviewId
      ) {
        return { status: 'refused', reason: 'review-unavailable' };
      }
      if (command.decision !== 'approve' && command.decision !== 'decline') {
        return { status: 'refused', reason: 'invalid-decision' };
      }
      if (approval.status !== 'pending') return { status: 'refused', reason: 'already-decided' };
      approval = Object.freeze({
        status: command.decision === 'approve' ? 'approved' : 'declined',
        decidedBy: principal.id,
        request,
      });
      return approval;
    },
  };
}
