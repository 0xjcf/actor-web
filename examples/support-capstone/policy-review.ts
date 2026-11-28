import {
  policies as fixturePolicies,
  tickets as fixtureTickets,
  type Policy,
  type Ticket,
} from './fixtures.js';
import type { Principal, Route } from './types.js';
import { feeScope, isSupportRole } from './types.js';

export type EvidenceRef = {
  readonly id: string;
  readonly route: Route;
};

export type ScriptedDecision =
  | { readonly status: 'recommend'; readonly route: Route; readonly citationId: string }
  | { readonly status: 'abstain' };

export type Proposer = (input: { readonly evidence: readonly EvidenceRef[] }) => ScriptedDecision;

export type PolicyReview =
  | {
      readonly status: 'recommended';
      readonly ticketId: string;
      readonly store: Ticket['store'];
      readonly route: Route;
      readonly citationId: string;
      readonly amountCents: number;
      readonly currency: 'USD';
      readonly scope: typeof feeScope;
    }
  | { readonly status: 'blocked'; readonly reason: 'NOT_EXPEDITED' | 'DELIVERED_ON_TIME' }
  | {
      readonly status: 'abstained';
      readonly reason: 'not-a-reviewer' | 'ticket-unavailable' | 'no-matching-policy';
    }
  | {
      readonly status: 'rejected';
      readonly reason: 'citation-not-retrieved' | 'route-not-supported';
    };

type AuthorizedEvidence = EvidenceRef & { readonly title: string };

/**
 * Same gates as Support Policy Retrieval: filter by store, audience, and effective
 * date before a citation can be accepted. The question is not an eligibility input.
 * A recommendation is not an approval and cannot choose the fee.
 */
export function reviewPolicy(
  principal: Principal,
  ticketId: string,
  options: {
    readonly tickets?: readonly Ticket[];
    readonly policies?: readonly Policy[];
    readonly propose?: Proposer;
  } = {}
): PolicyReview {
  if (!isSupportRole(principal.role)) return { status: 'abstained', reason: 'not-a-reviewer' };
  const ticket = (options.tickets ?? fixtureTickets).find(
    (row) => row.store === principal.store && row.id === ticketId
  );
  if (!ticket) return { status: 'abstained', reason: 'ticket-unavailable' };

  const evidence = authorizeEvidence(options.policies ?? fixturePolicies, principal, ticket);
  if (evidence.length === 0) return { status: 'abstained', reason: 'no-matching-policy' };
  const decision = (options.propose ?? defaultProposal)({
    evidence: evidence.map((item) => ({ id: item.id, route: item.route })),
  });
  if (decision.status === 'abstain') return { status: 'abstained', reason: 'no-matching-policy' };

  const cited = evidence.find((item) => item.id === decision.citationId);
  if (!cited) return { status: 'rejected', reason: 'citation-not-retrieved' };
  if (cited.route !== decision.route) return { status: 'rejected', reason: 'route-not-supported' };
  if (
    !ticket.expedited ||
    !Number.isSafeInteger(ticket.expeditedFeeCents) ||
    ticket.expeditedFeeCents <= 0
  ) {
    return { status: 'blocked', reason: 'NOT_EXPEDITED' };
  }
  if (ticket.deliveryDate <= ticket.promisedDate)
    return { status: 'blocked', reason: 'DELIVERED_ON_TIME' };
  return {
    status: 'recommended',
    ticketId: ticket.id,
    store: ticket.store,
    route: decision.route,
    citationId: cited.id,
    amountCents: ticket.expeditedFeeCents,
    currency: 'USD',
    scope: feeScope,
  };
}

export function defaultProposal(input: {
  readonly evidence: readonly EvidenceRef[];
}): ScriptedDecision {
  const section =
    input.evidence.find((item) => item.route === 'exception-review') ??
    input.evidence.find((item) => item.route === 'standard-review');
  if (!section) return { status: 'abstain' };
  return { status: 'recommend', route: section.route, citationId: section.id };
}

function authorizeEvidence(
  corpus: readonly Policy[],
  principal: Principal,
  ticket: Ticket
): readonly AuthorizedEvidence[] {
  return corpus
    .filter(
      (policy) =>
        policy.store === principal.store &&
        (policy.visibility === 'standard' || principal.role === 'supervisor') &&
        policy.effectiveFrom <= ticket.orderDate &&
        (policy.effectiveUntil === undefined || ticket.orderDate < policy.effectiveUntil)
    )
    .flatMap((policy) =>
      policy.sections.flatMap((section) => {
        if (section.route !== 'standard-review' && section.route !== 'exception-review') return [];
        return [{ id: `${policy.id}#${section.id}`, route: section.route, title: policy.title }];
      })
    );
}
