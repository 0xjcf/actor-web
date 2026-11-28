import { type FixtureSession, sessions } from './fixtures.js';
import { isTicketId } from './ids.js';
import type { Principal } from './types.js';

export type IngressBody = {
  readonly ticketId?: unknown;
  readonly question?: unknown;
  readonly claimedRole?: unknown;
  readonly claimedStore?: unknown;
  readonly claimedAmountCents?: unknown;
  readonly dispatch?: unknown;
};

export type AdmittedIngress = {
  readonly status: 'admitted';
  readonly principal: Principal;
  readonly ticketId: string;
  readonly question: string;
};

export type IngressRefusal = {
  readonly status: 'refused';
  readonly reason: 'unauthenticated' | 'invalid-request';
};

export type IngressResult = AdmittedIngress | IngressRefusal;

const bearerPattern = /^Bearer ([A-Za-z0-9-]{8,80})$/;

function principalFromToken(
  authorization: string | undefined,
  directory: readonly FixtureSession[]
): Principal | undefined {
  const token = authorization ? bearerPattern.exec(authorization)?.[1] : undefined;
  if (!token) return undefined;
  const session = directory.find((row) => row.token === token);
  if (!session) return undefined;
  return { ...session.principal };
}

/**
 * Fixture sessions stand in for verified claims. Identity comes only from the
 * authorization header. Role, store, amount, and dispatch fields in the body are ignored.
 */
export function admitFixtureIngress(
  authorization: string | undefined,
  body: IngressBody,
  directory: readonly FixtureSession[] = sessions
): IngressResult {
  const principal = principalFromToken(authorization, directory);
  if (!principal) return { status: 'refused', reason: 'unauthenticated' };
  if (!isTicketId(body.ticketId)) return { status: 'refused', reason: 'invalid-request' };
  if (typeof body.question !== 'string') return { status: 'refused', reason: 'invalid-request' };
  const question = body.question.trim();
  if (question.length === 0 || question.length > 480) {
    return { status: 'refused', reason: 'invalid-request' };
  }
  return { status: 'admitted', principal, ticketId: body.ticketId, question };
}

export function principalFor(
  authorization: string | undefined,
  directory: readonly FixtureSession[] = sessions
): Principal | undefined {
  return principalFromToken(authorization, directory);
}
