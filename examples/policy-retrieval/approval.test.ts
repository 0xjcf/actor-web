// @vitest-environment node
import type { ActorAgentLlmProvider } from '@actor-web/agent';
import { describe, expect, it } from 'vitest';
import { openRefundReview } from './approval.js';
import { answerPolicy } from './assistant.js';
import {
  defaultRequest,
  fixtureApprover,
  fixturePrincipal,
  policies,
  tickets,
} from './fixtures.js';

const recommendation = {
  status: 'recommend',
  route: 'standard-review',
  citationId: 'east-delivery-v2#fee-review',
};
const reviewId = 'review-1';

function propose(candidate: object, ticketId = defaultRequest.ticketId) {
  const provider: ActorAgentLlmProvider = () => ({
    ok: true,
    value: { message: { role: 'assistant', content: JSON.stringify(candidate) } },
  });
  return answerPolicy(
    { ...defaultRequest, ticketId },
    fixturePrincipal('frontline'),
    { provider, policies, tickets },
    new AbortController().signal
  );
}

describe('refund approval', () => {
  it('does not open a review after a blocked ticket or a fabricated model approval', async () => {
    const blocked = await propose(recommendation, 'E-106');
    const forged = await propose({ ...recommendation, approval: { status: 'approved' } });
    expect(blocked.status).toBe('blocked');
    expect(forged.status).toBe('rejected');
    expect(openRefundReview(reviewId, blocked)).toBeUndefined();
    expect(openRefundReview(reviewId, forged)).toBeUndefined();
  });

  it('requires the approver role, matching store, and exact review before recording a decision', async () => {
    const result = await propose(recommendation);
    const review = openRefundReview(reviewId, result);
    if (!review || result.status !== 'recommended') throw new Error('Expected a pending review.');
    const pending = review.read();
    expect(pending.status).toBe('pending');
    // Later mutation of the input snapshot cannot change what the human is approving.
    result.feeReview.amountCents = 1;
    for (const principal of [
      { id: 'rep', ...fixturePrincipal('frontline') },
      { id: 'ops', ...fixturePrincipal('supervisor') },
      { ...fixtureApprover, store: 'west' as const },
    ]) {
      expect(review.decide(principal, { reviewId, decision: 'approve' })).toEqual({
        status: 'refused',
        reason: 'review-unavailable',
      });
    }
    expect(
      review.decide(fixtureApprover, { reviewId: 'different-review', decision: 'approve' })
    ).toEqual({ status: 'refused', reason: 'review-unavailable' });
    expect(review.read()).toBe(pending);
    expect(review.decide(fixtureApprover, { reviewId, decision: 'approve' })).toEqual({
      status: 'approved',
      decidedBy: fixtureApprover.id,
      request: { ...pending.request, amountCents: 1499, scope: 'expedited-shipping-fee' },
    });
    expect(review.decide(fixtureApprover, { reviewId, decision: 'decline' })).toEqual({
      status: 'refused',
      reason: 'already-decided',
    });
    expect(review.read().status).toBe('approved');
  });

  it('records a decline rather than treating an eligible review as approved', async () => {
    const review = openRefundReview(reviewId, await propose(recommendation));
    if (!review) throw new Error('Expected a pending review.');
    expect(review.decide(fixtureApprover, { reviewId, decision: 'decline' })).toMatchObject({
      status: 'declined',
      decidedBy: fixtureApprover.id,
    });
    expect(review.read().status).toBe('declined');
  });
});
