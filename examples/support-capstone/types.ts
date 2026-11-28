export const stores = ['east', 'west'] as const;
export type Store = (typeof stores)[number];

export const supportRoles = ['frontline', 'supervisor'] as const;
export type SupportRole = (typeof supportRoles)[number];
export type Role = SupportRole | 'refund-approver' | 'operator';

export type Principal = {
  readonly id: string;
  readonly store: Store;
  readonly role: Role;
};

export const routes = ['standard-review', 'exception-review'] as const;
export type Route = (typeof routes)[number];

export const feeScope = 'expedited-shipping-fee' as const;
export type FeeScope = typeof feeScope;

export function isStore(value: unknown): value is Store {
  return value === 'east' || value === 'west';
}

export function isSupportRole(value: unknown): value is SupportRole {
  return value === 'frontline' || value === 'supervisor';
}

export function isRoute(value: unknown): value is Route {
  return value === 'standard-review' || value === 'exception-review';
}
