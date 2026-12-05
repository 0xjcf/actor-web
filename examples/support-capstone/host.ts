import {
  type ApprovalRecord,
  approvalRequestFrom,
  decideApproval,
  pendingApproval,
  sameApprovalRequest,
} from './approval.js';
import { fileApprovalStore, fileAuditStore, fileOutcomeStore } from './file-store.js';
import { isReviewId, reviewIdFor } from './ids.js';
import { admitFixtureIngress, type IngressBody, principalFor } from './ingress.js';
import {
  applyExecute,
  applyLookup,
  degradedOutcome,
  type OutcomeRecord,
  planDispatch,
  planReconcile,
} from './outcome.js';
import { type PolicyReview, type Proposer, reviewPolicy } from './policy-review.js';
import type { ApprovalStore, AuditStore, OutcomeStore, RefundPort } from './ports.js';
import {
  metadataEvent,
  metadataTrace,
  type OperatorProjection,
  projectCase,
} from './projection.js';
import { createRefundAdapter, type FaultMode } from './refund-adapter.js';

export type HostView = {
  readonly projection: OperatorProjection;
  readonly trace: ReturnType<typeof metadataTrace>;
  readonly refusal: { readonly reason: string } | null;
};

export type SupportHost = {
  request(authorization: string | undefined, body: IngressBody): HostView;
  decide(authorization: string | undefined, reviewId: string, decision: string): HostView;
  dispatch(reviewId: string): HostView;
  reconcile(reviewId: string): HostView;
  writes(): number;
};

type Stores = {
  readonly approvals: ApprovalStore;
  readonly outcomes: OutcomeStore;
  readonly audits: AuditStore;
  readonly refunds: RefundPort;
  readonly propose?: Proposer;
};

export function openSupportHost(
  directory: string,
  fault: FaultMode = 'none',
  options: { readonly propose?: Proposer } = {}
): SupportHost {
  return createHost({
    approvals: fileApprovalStore(directory),
    outcomes: fileOutcomeStore(directory),
    audits: fileAuditStore(directory),
    refunds: createRefundAdapter(directory, fault),
    propose: options.propose,
  });
}

export function createHost(stores: Stores): SupportHost {
  const view = (
    ticketId: string,
    ingress: 'admitted' | 'refused',
    review: PolicyReview | null,
    reviewId: string | null,
    refusal: HostView['refusal'],
    ingressRefusal: 'unauthenticated' | 'invalid-request' | null = null
  ): HostView => {
    const approval = reviewId ? stores.approvals.read(reviewId) : null;
    const outcome = reviewId ? stores.outcomes.read(reviewId) : null;
    const events = reviewId ? stores.audits.read(reviewId) : [];
    return {
      projection: projectCase({
        ticketId,
        ingress,
        review,
        approval,
        outcome,
        writes: stores.refunds.writes(),
        refusal: ingressRefusal,
      }),
      trace: metadataTrace(events),
      refusal,
    };
  };

  const remember = (reviewId: string, event: ReturnType<typeof metadataEvent>) => {
    stores.audits.append(reviewId, event);
  };

  const openApproval = (review: PolicyReview): ApprovalRecord | null => {
    const request = approvalRequestFrom(review);
    if (!request) return null;
    const pending = pendingApproval(request);
    if (stores.approvals.create(pending)) return pending;
    const existing = stores.approvals.read(request.reviewId);
    if (!existing || !sameApprovalRequest(existing.request, request)) {
      throw new Error('Approval record does not match the host review');
    }
    return existing;
  };

  const follow = (
    reviewId: string,
    ticketId: string,
    planType: 'dispatch' | 'reconcile'
  ): HostView => {
    const approval = stores.approvals.read(reviewId);
    const outcome = stores.outcomes.read(reviewId);
    const plan = planType === 'dispatch' ? planDispatch(approval, outcome) : planReconcile(outcome);
    if (plan.type === 'hold') {
      remember(reviewId, metadataEvent(planType, reviewId, ticketId, plan.outcome.status));
      return view(ticketId, 'admitted', null, reviewId, null);
    }
    if (plan.type === 'refuse') {
      remember(reviewId, metadataEvent(planType, reviewId, ticketId, plan.reason));
      return view(ticketId, 'admitted', null, reviewId, { reason: plan.reason });
    }
    if (plan.type === 'record') {
      stores.outcomes.write(reviewId, plan.outcome);
      remember(reviewId, metadataEvent(planType, reviewId, ticketId, plan.outcome.status));
      return view(ticketId, 'admitted', null, reviewId, null);
    }
    if (plan.type === 'lookup') {
      const next = applyLookup(plan.attempt, stores.refunds.lookup(plan.attempt));
      stores.outcomes.write(reviewId, next);
      remember(reviewId, metadataEvent(planType, reviewId, ticketId, next.status));
      return view(ticketId, 'admitted', null, reviewId, null);
    }
    const readiness = stores.refunds.probe();
    if (readiness.status === 'degraded') {
      const degraded = degradedOutcome();
      stores.outcomes.write(reviewId, degraded);
      remember(reviewId, metadataEvent(planType, reviewId, ticketId, degraded.status));
      return view(ticketId, 'admitted', null, reviewId, null);
    }
    const claimed: OutcomeRecord = { status: 'awaiting-receipt', attempt: plan.attempt };
    stores.outcomes.write(reviewId, claimed);
    const next = applyExecute(plan.attempt, stores.refunds.execute(plan.attempt));
    stores.outcomes.write(reviewId, next);
    remember(reviewId, metadataEvent(planType, reviewId, ticketId, next.status));
    return view(ticketId, 'admitted', null, reviewId, null);
  };

  return {
    writes: () => stores.refunds.writes(),
    request(authorization, body) {
      const admitted = admitFixtureIngress(authorization, body);
      if (admitted.status === 'refused') {
        return {
          projection: projectCase({
            ticketId: 'invalid',
            ingress: 'refused',
            review: null,
            approval: null,
            outcome: null,
            writes: stores.refunds.writes(),
            refusal: admitted.reason,
          }),
          trace: metadataTrace([
            metadataEvent(
              'ingress',
              null,
              'invalid',
              admitted.reason === 'invalid-request' ? 'invalid-request' : 'unauthenticated'
            ),
          ]),
          refusal: { reason: admitted.reason },
        };
      }
      const reviewId = reviewIdFor(admitted.principal.store, admitted.ticketId);
      const existing = stores.approvals.read(reviewId);
      if (existing) {
        remember(reviewId, metadataEvent('ingress', reviewId, admitted.ticketId, 'admitted'));
        remember(reviewId, metadataEvent('review', reviewId, admitted.ticketId, 'existing'));
        const outcome = stores.outcomes.read(reviewId);
        if (outcome?.status === 'unknown' || outcome?.status === 'awaiting-receipt') {
          return follow(reviewId, admitted.ticketId, 'reconcile');
        }
        return view(admitted.ticketId, 'admitted', null, reviewId, null);
      }
      const review = reviewPolicy(admitted.principal, admitted.ticketId, {
        propose: stores.propose,
      });
      remember(reviewId, metadataEvent('ingress', reviewId, admitted.ticketId, 'admitted'));
      remember(reviewId, metadataEvent('review', reviewId, admitted.ticketId, review.status));
      const opened = openApproval(review);
      if (opened) {
        remember(reviewId, metadataEvent('approval', reviewId, admitted.ticketId, opened.status));
      }
      return view(admitted.ticketId, 'admitted', review, reviewId, null);
    },
    decide(authorization, reviewId, decision) {
      const principal = principalFor(authorization);
      if (!principal || !isReviewId(reviewId)) {
        return {
          projection: projectCase({
            ticketId: 'invalid',
            ingress: 'refused',
            review: null,
            approval: null,
            outcome: null,
            writes: stores.refunds.writes(),
            refusal: principal ? 'invalid-request' : 'unauthenticated',
          }),
          trace: metadataTrace([
            metadataEvent(
              'approval',
              null,
              'invalid',
              principal ? 'invalid-request' : 'unauthenticated'
            ),
          ]),
          refusal: { reason: principal ? 'invalid-request' : 'unauthenticated' },
        };
      }
      const current = stores.approvals.read(reviewId);
      const decided = decideApproval(current, principal, { reviewId, decision });
      if (decided.status === 'refused') {
        remember(
          reviewId,
          metadataEvent(
            'approval',
            reviewId,
            current?.request.ticketId ?? 'invalid',
            decided.reason
          )
        );
        return view(current?.request.ticketId ?? 'invalid', 'admitted', null, reviewId, {
          reason: decided.reason,
        });
      }
      stores.approvals.write(decided);
      remember(
        reviewId,
        metadataEvent('approval', reviewId, decided.request.ticketId, decided.status)
      );
      return view(decided.request.ticketId, 'admitted', null, reviewId, null);
    },
    dispatch(reviewId) {
      if (!isReviewId(reviewId)) {
        return view(
          'invalid',
          'refused',
          null,
          null,
          { reason: 'review-unavailable' },
          'invalid-request'
        );
      }
      const approval = stores.approvals.read(reviewId);
      return follow(reviewId, approval?.request.ticketId ?? 'invalid', 'dispatch');
    },
    reconcile(reviewId) {
      if (!isReviewId(reviewId)) {
        return view(
          'invalid',
          'refused',
          null,
          null,
          { reason: 'review-unavailable' },
          'invalid-request'
        );
      }
      const approval = stores.approvals.read(reviewId);
      return follow(reviewId, approval?.request.ticketId ?? 'invalid', 'reconcile');
    },
  };
}
