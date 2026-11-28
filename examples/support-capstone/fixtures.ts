import type { Principal, Route, Store } from './types.js';

export type FixtureSession = {
  readonly token: string;
  readonly principal: Principal;
};

export const sessions = [
  {
    token: 'fixture-east-frontline',
    principal: { id: 'rep-east', store: 'east', role: 'frontline' },
  },
  {
    token: 'fixture-east-supervisor',
    principal: { id: 'ops-east', store: 'east', role: 'supervisor' },
  },
  {
    token: 'fixture-east-approver',
    principal: { id: 'east-refund-approver', store: 'east', role: 'refund-approver' },
  },
  {
    token: 'fixture-west-approver',
    principal: { id: 'west-refund-approver', store: 'west', role: 'refund-approver' },
  },
  {
    token: 'fixture-east-operator',
    principal: { id: 'east-operator', store: 'east', role: 'operator' },
  },
] as const satisfies readonly FixtureSession[];

export function fixtureAuthorization(token: string): string {
  return `Bearer ${token}`;
}

export const canaries = {
  question: 'CANARY-QUESTION-SECRET',
  excerpt: 'CANARY-POLICY-EXCERPT',
  providerBody: 'CANARY-PROVIDER-BODY',
} as const;

export type Ticket = {
  readonly id: string;
  readonly store: Store;
  readonly orderDate: string;
  readonly promisedDate: string;
  readonly deliveryDate: string;
  readonly expedited: boolean;
  readonly expeditedFeeCents: number;
};

const eastLate: Ticket = {
  id: 'E-104',
  store: 'east',
  orderDate: '2026-06-10',
  promisedDate: '2026-06-12',
  deliveryDate: '2026-06-15',
  expedited: true,
  expeditedFeeCents: 1499,
};

export const tickets: readonly Ticket[] = [
  eastLate,
  { ...eastLate, id: 'E-106', deliveryDate: '2026-06-12' },
  { ...eastLate, id: 'E-107', expedited: false, expeditedFeeCents: 0 },
  { ...eastLate, id: 'W-204', store: 'west' },
];

export const question = `The expedited order arrived after the promised delivery date. Can we refund the expedited shipping fee? ${canaries.question}`;

export type PolicySection = {
  readonly id: string;
  readonly text: string;
  readonly route?: Route;
};

export type Policy = {
  readonly id: string;
  readonly store: Store;
  readonly visibility: 'standard' | 'supervisors';
  readonly title: string;
  readonly effectiveFrom: string;
  readonly effectiveUntil?: string;
  readonly sections: readonly PolicySection[];
};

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
        text: `Archived fee review. ${canaries.excerpt}`,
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
        text: `If the expedited delivery missed the promised date, submit the shipping fee for standard review. Do not promise a refund. ${canaries.excerpt}`,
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
        text: `Escalate a late expedited shipping fee through the East exception queue. A separate approver decides. ${canaries.excerpt}`,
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
        text: `West exception queue. ${canaries.excerpt}`,
      },
    ],
  },
];
