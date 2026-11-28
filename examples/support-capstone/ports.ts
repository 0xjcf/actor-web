import type { ApprovalRecord } from './approval.js';
import type {
  ExecuteFact,
  LookupFact,
  OutcomeRecord,
  Readiness,
  RefundAttempt,
} from './outcome.js';
import type { MetadataEvent } from './projection.js';

export type ApprovalStore = {
  read(reviewId: string): ApprovalRecord | null;
  /** First writer wins. Returns false when a record already exists. */
  create(record: ApprovalRecord): boolean;
  write(record: ApprovalRecord): void;
};

export type OutcomeStore = {
  read(reviewId: string): OutcomeRecord | null;
  write(reviewId: string, record: OutcomeRecord): void;
};

export type AuditStore = {
  read(reviewId: string): readonly MetadataEvent[];
  append(reviewId: string, event: MetadataEvent): readonly MetadataEvent[];
};

/**
 * Explicit effect port. Lookup and probe must not submit a write.
 * The simulated provider is not a payment integration.
 */
export type RefundPort = {
  probe(): Readiness;
  execute(attempt: RefundAttempt): ExecuteFact;
  lookup(attempt: RefundAttempt): LookupFact;
  writes(): number;
};
