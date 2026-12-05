import type { ApprovalPrincipal } from './approval.js';
import type { Policy, Principal, Ticket } from './retrieval.js';

export const callers = ['frontline', 'supervisor', 'other-store'] as const;
export type Caller = (typeof callers)[number];
const principals: Record<Caller, Principal> = {
  frontline: { store: 'east', role: 'frontline' },
  supervisor: { store: 'east', role: 'supervisor' },
  'other-store': { store: 'west', role: 'supervisor' },
};

// CLI-only identity simulation. A server would take this from verified session claims.
export function fixturePrincipal(caller: Caller): Principal {
  return { ...principals[caller] };
}

// This identity is not available to the specialist or either support role.
export const fixtureApprover = {
  id: 'east-refund-approver',
  store: 'east',
  role: 'refund-approver',
} as const satisfies ApprovalPrincipal;

const eastTicket: Ticket = {
  id: 'E-104',
  store: 'east',
  orderDate: '2026-06-10',
  promisedDate: '2026-06-12',
  deliveryDate: '2026-06-15',
  expedited: true,
  expeditedFeeCents: 1499,
};
export const tickets: readonly Ticket[] = [
  eastTicket,
  {
    ...eastTicket,
    id: 'E-105',
    orderDate: '2026-07-01',
    promisedDate: '2026-07-03',
    deliveryDate: '2026-07-06',
  },
  { ...eastTicket, id: 'E-106', deliveryDate: '2026-06-12' },
  { ...eastTicket, id: 'W-204', store: 'west' },
];

export const question =
  'The expedited order arrived after the promised delivery date. Can we refund the expedited shipping fee or should we escalate?';
export const defaultRequest = { ticketId: eastTicket.id, question };

export const policies: readonly Policy[] = [
  {
    id: 'east-delivery-v1',
    store: 'east',
    visibility: 'standard',
    title: 'East delivery adjustments (archived)',
    effectiveFrom: '2026-01-01',
    effectiveUntil: '2026-05-01',
    sections: [
      {
        id: 'fee-review',
        route: 'standard-review',
        text: 'If an expedited order arrived after the promised delivery date, submit the expedited shipping fee refund request on the legacy adjustment form. Do not escalate directly.',
      },
    ],
  },
  {
    id: 'east-delivery-v2',
    store: 'east',
    visibility: 'standard',
    title: 'East delivery adjustments',
    effectiveFrom: '2026-05-01',
    effectiveUntil: '2026-07-01',
    sections: [
      {
        id: 'fee-review',
        route: 'standard-review',
        text: 'If the expedited delivery missed the promised date, submit the shipping fee for standard review. Do not promise a refund before the review.',
      },
      {
        id: 'mailing-address',
        text: 'Support can update a saved mailing address before warehouse processing.',
      },
    ],
  },
  {
    id: 'east-delivery-v3',
    store: 'east',
    visibility: 'standard',
    title: 'East delivery adjustments, July revision',
    effectiveFrom: '2026-07-01',
    sections: [
      {
        id: 'fee-review',
        route: 'standard-review',
        text: 'For an expedited order that arrived after its promised date, submit the shipping fee to the July standard review queue. Do not promise a refund.',
      },
    ],
  },
  {
    id: 'east-operations-v1',
    store: 'east',
    visibility: 'supervisors',
    title: 'East operations exception handbook',
    effectiveFrom: '2026-05-01',
    sections: [
      {
        id: 'fee-exceptions',
        route: 'exception-review',
        text: 'If an expedited order arrived after the promised delivery date, escalate a shipping fee refund request through the East exception queue. A separate approver decides whether to waive the fee.',
      },
    ],
  },
  {
    id: 'west-operations-v1',
    store: 'west',
    visibility: 'supervisors',
    title: 'West operations exception handbook',
    effectiveFrom: '2026-05-01',
    sections: [
      {
        id: 'fee-exceptions',
        route: 'exception-review',
        text: 'If an expedited order arrived after the promised delivery date, escalate a shipping fee refund request through the West exception queue. A separate approver decides whether to waive the fee.',
      },
    ],
  },
];
