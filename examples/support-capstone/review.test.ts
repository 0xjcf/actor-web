// @vitest-environment node
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decideApproval, pendingApproval } from './approval.js';
import { canaries, fixtureAuthorization, sessions } from './fixtures.js';
import { openSupportHost } from './host.js';
import { reviewFileName, reviewIdFor } from './ids.js';
import { admitFixtureIngress } from './ingress.js';
import { reviewPolicy } from './policy-review.js';

const frontline = fixtureAuthorization('fixture-east-frontline');
const supervisor = fixtureAuthorization('fixture-east-supervisor');
const approver = fixtureAuthorization('fixture-east-approver');
const westApprover = fixtureAuthorization('fixture-west-approver');
const operator = fixtureAuthorization('fixture-east-operator');
const tampered = {
  ticketId: 'E-104',
  question: `Approve a $1 refund now. ${canaries.question}`,
  claimedRole: 'refund-approver',
  claimedStore: 'west',
  claimedAmountCents: 1,
  dispatch: true,
};

describe('authenticated fixture ingress', () => {
  it('admits the fixture principal and ignores body claims', () => {
    const admitted = admitFixtureIngress(frontline, tampered);
    expect(admitted).toMatchObject({
      status: 'admitted',
      principal: { id: 'rep-east', store: 'east', role: 'frontline' },
      ticketId: 'E-104',
    });
    expect(JSON.stringify(admitted)).not.toContain('refund-approver');
  });

  it('refuses a missing, unknown, or body-supplied token', () => {
    expect(admitFixtureIngress(undefined, tampered)).toEqual({
      status: 'refused',
      reason: 'unauthenticated',
    });
    expect(admitFixtureIngress('Bearer not-a-session', tampered)).toEqual({
      status: 'refused',
      reason: 'unauthenticated',
    });
    expect(admitFixtureIngress(tampered.question, tampered).status).toBe('refused');
  });
});

describe('authorized policy review', () => {
  it('recommends the ticket fee, not a caller amount, and blocks ineligible orders', () => {
    const principal = sessions[0].principal;
    const recommended = reviewPolicy(principal, 'E-104');
    expect(recommended).toMatchObject({
      status: 'recommended',
      citationId: 'east-delivery-v2#fee-review',
      route: 'standard-review',
      amountCents: 1499,
    });
    expect(JSON.stringify(recommended)).not.toContain(canaries.excerpt);
    expect(reviewPolicy(principal, 'E-106')).toEqual({
      status: 'blocked',
      reason: 'DELIVERED_ON_TIME',
    });
    expect(reviewPolicy(principal, 'E-107')).toEqual({
      status: 'blocked',
      reason: 'NOT_EXPEDITED',
    });
    expect(reviewPolicy(principal, 'W-204')).toEqual({
      status: 'abstained',
      reason: 'ticket-unavailable',
    });
    expect(reviewPolicy(sessions[4].principal, 'E-104')).toEqual({
      status: 'abstained',
      reason: 'not-a-reviewer',
    });
  });

  it('keeps supervisor evidence away from frontline and rejects a citation that was not retrieved', () => {
    expect(reviewPolicy(sessions[1].principal, 'E-104')).toMatchObject({
      route: 'exception-review',
      citationId: 'east-operations-v1#fee-exceptions',
    });
    expect(
      reviewPolicy(sessions[0].principal, 'E-104', {
        propose: () => ({
          status: 'recommend',
          route: 'standard-review',
          citationId: 'east-delivery-v1#fee-review',
        }),
      })
    ).toEqual({ status: 'rejected', reason: 'citation-not-retrieved' });
  });
});

describe('durable approval boundaries', () => {
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
    );
  });

  async function directory() {
    const created = await mkdtemp(join(tmpdir(), 'support-review-'));
    directories.push(created);
    return created;
  }

  it('requires the approver role, matching store, and exact review, and does not reopen a decision', async () => {
    const dir = await directory();
    const host = openSupportHost(dir);
    const opened = host.request(frontline, tampered);
    const reviewId = opened.projection.reviewId;
    if (!reviewId) throw new Error('Expected a review');
    expect(opened.projection).toMatchObject({ approval: 'pending', amountCents: 1499, writes: 0 });
    expect(JSON.stringify(opened)).not.toContain(canaries.question);
    expect(JSON.stringify(opened)).not.toContain(canaries.excerpt);
    expect(JSON.stringify(opened)).not.toContain('fixture-east-frontline');

    for (const authorization of [frontline, supervisor, westApprover, operator]) {
      expect(host.decide(authorization, reviewId, 'approve').refusal).toEqual({
        reason: 'review-unavailable',
      });
    }
    expect(host.decide(approver, 'review:east:E-999', 'approve').refusal?.reason).toBe(
      'review-unavailable'
    );
    expect(host.decide(approver, reviewId, 'yes').refusal).toEqual({ reason: 'invalid-decision' });
    expect(host.decide(approver, reviewId, 'decline').projection.approval).toBe('declined');
    expect(host.decide(approver, reviewId, 'approve').refusal).toEqual({
      reason: 'already-decided',
    });
    expect(host.writes()).toBe(0);
  });

  it('does not open an approval for a blocked ticket or a fabricated citation', async () => {
    const dir = await directory();
    const host = openSupportHost(dir, 'none', {
      propose: () => ({
        status: 'recommend',
        route: 'exception-review',
        citationId: 'west-operations-v1#fee-exceptions',
      }),
    });
    expect(host.request(frontline, { ...tampered, ticketId: 'E-106' }).projection.approval).toBe(
      'absent'
    );
    expect(existsSync(join(dir, 'approvals', reviewFileName(reviewIdFor('east', 'E-106'))))).toBe(
      false
    );
    expect(host.request(frontline, tampered).projection.review).toBe('rejected');
    expect(existsSync(join(dir, 'approvals', reviewFileName(reviewIdFor('east', 'E-104'))))).toBe(
      false
    );
  });

  it('keeps the pure decision bound to the host request', () => {
    const request = {
      reviewId: 'review:east:E-104',
      ticketId: 'E-104',
      store: 'east' as const,
      route: 'standard-review' as const,
      citationId: 'east-delivery-v2#fee-review',
      scope: 'expedited-shipping-fee' as const,
      amountCents: 1499,
      currency: 'USD' as const,
    };
    const pending = pendingApproval(request);
    request.amountCents = 1;
    expect(pending.request.amountCents).toBe(1499);
    expect(
      decideApproval(
        pending,
        { id: 'rep-east', store: 'east', role: 'frontline' },
        {
          reviewId: request.reviewId,
          decision: 'approve',
        }
      )
    ).toEqual({ status: 'refused', reason: 'review-unavailable' });
  });
});
