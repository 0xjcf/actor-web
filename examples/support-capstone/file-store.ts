import { join } from 'node:path';
import type { ApprovalRecord, ApprovalRequest } from './approval.js';
import { durableRecord } from './durable-record.js';
import { isReviewId, reviewFileName } from './ids.js';
import type { OutcomeRecord, RefundAttempt } from './outcome.js';
import type { ApprovalStore, AuditStore, OutcomeStore } from './ports.js';
import type { MetadataEvent, TraceStatus } from './projection.js';
import { feeScope, isRoute, isStore } from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function parseRequest(value: unknown): ApprovalRequest | null {
  if (!isRecord(value)) return null;
  const reviewId = readString(value.reviewId);
  const ticketId = readString(value.ticketId);
  const citationId = readString(value.citationId);
  const amountCents = value.amountCents;
  if (
    !reviewId ||
    !isReviewId(reviewId) ||
    !ticketId ||
    !isStore(value.store) ||
    !isRoute(value.route) ||
    !citationId ||
    value.scope !== feeScope ||
    value.currency !== 'USD' ||
    typeof amountCents !== 'number' ||
    !Number.isSafeInteger(amountCents) ||
    amountCents <= 0
  ) {
    return null;
  }
  return {
    reviewId,
    ticketId,
    store: value.store,
    route: value.route,
    citationId,
    scope: feeScope,
    amountCents,
    currency: 'USD',
  };
}

export function parseApproval(value: unknown): ApprovalRecord | null {
  if (!isRecord(value)) return null;
  const request = parseRequest(value.request);
  if (!request) return null;
  if (value.status === 'pending') return { status: 'pending', request };
  const decidedBy = readString(value.decidedBy);
  if ((value.status === 'approved' || value.status === 'declined') && decidedBy) {
    return { status: value.status, decidedBy, request };
  }
  return null;
}

function parseAttempt(value: unknown, request: ApprovalRequest): RefundAttempt | null {
  if (!isRecord(value)) return null;
  if (
    value.attemptId !== `attempt:${request.reviewId}` ||
    value.reviewId !== request.reviewId ||
    value.ticketId !== request.ticketId ||
    value.store !== request.store ||
    value.amountCents !== request.amountCents ||
    value.currency !== 'USD' ||
    value.adapterGeneration !== 1
  ) {
    return null;
  }
  return {
    attemptId: `attempt:${request.reviewId}`,
    reviewId: request.reviewId,
    ticketId: request.ticketId,
    store: request.store,
    amountCents: request.amountCents,
    currency: 'USD',
    adapterGeneration: 1,
  };
}

export function parseOutcome(value: unknown): OutcomeRecord | null {
  if (!isRecord(value)) return null;
  if (value.status === 'provider-degraded' && value.code === 'PROVIDER_UNAVAILABLE') {
    return { status: 'provider-degraded', code: 'PROVIDER_UNAVAILABLE' };
  }
  if (value.status === 'refused' && value.reason === 'approval-declined') {
    return { status: 'refused', reason: 'approval-declined' };
  }
  if (value.status === 'refused' && value.reason === 'review-unavailable') {
    return { status: 'refused', reason: 'review-unavailable' };
  }
  const attempt = parseAttempt(value.attempt, {
    reviewId: isRecord(value.attempt) ? String(value.attempt.reviewId ?? '') : '',
    ticketId: isRecord(value.attempt) ? String(value.attempt.ticketId ?? '') : '',
    store: isRecord(value.attempt) && isStore(value.attempt.store) ? value.attempt.store : 'east',
    route: 'standard-review',
    citationId: 'unused',
    scope: feeScope,
    amountCents:
      isRecord(value.attempt) && typeof value.attempt.amountCents === 'number'
        ? value.attempt.amountCents
        : 0,
    currency: 'USD',
  });
  if (!attempt) return null;
  if (value.status === 'awaiting-receipt') return { status: 'awaiting-receipt', attempt };
  if (
    value.status === 'unknown' &&
    (value.reason === 'dispatch-timeout' || value.reason === 'receipt-unavailable')
  ) {
    return { status: 'unknown', attempt, reason: value.reason };
  }
  const providerRef = readString(value.providerRef);
  if (value.status === 'settled' && providerRef?.startsWith('sim:')) {
    return { status: 'settled', attempt, providerRef };
  }
  return null;
}

const traceTypes = new Set(['ingress', 'review', 'approval', 'dispatch', 'reconcile']);
const traceStatuses = new Set<TraceStatus>([
  'admitted',
  'unauthenticated',
  'invalid-request',
  'recommended',
  'blocked',
  'abstained',
  'rejected',
  'pending',
  'approved',
  'declined',
  'already-decided',
  'review-unavailable',
  'invalid-decision',
  'approval-pending',
  'approval-declined',
  'awaiting-receipt',
  'unknown',
  'settled',
  'refused',
  'provider-degraded',
  'existing',
]);

function parseEvents(value: unknown): MetadataEvent[] | null {
  if (!Array.isArray(value)) return null;
  const events: MetadataEvent[] = [];
  for (const item of value) {
    if (!isRecord(item) || !traceTypes.has(String(item.type))) return null;
    const ticketId = readString(item.ticketId);
    const status = readString(item.status);
    if (!ticketId || !status || !traceStatuses.has(status as TraceStatus)) return null;
    const reviewId = item.reviewId === null ? null : readString(item.reviewId);
    if (reviewId === undefined || (reviewId !== null && !isReviewId(reviewId))) return null;
    events.push({
      type: item.type as MetadataEvent['type'],
      reviewId,
      ticketId,
      status: status as TraceStatus,
    });
  }
  return events;
}

function requireParsed<T>(
  value: unknown | null,
  parse: (input: unknown) => T | null,
  label: string
): T | null {
  if (value === null) return null;
  const parsed = parse(value);
  if (!parsed) throw new Error(`Corrupt ${label} record`);
  return parsed;
}

export function fileApprovalStore(directory: string): ApprovalStore {
  const root = join(directory, 'approvals');
  return {
    read(reviewId) {
      return requireParsed(
        durableRecord(root, reviewFileName(reviewId)).read(),
        parseApproval,
        'approval'
      );
    },
    create(record) {
      return durableRecord(root, reviewFileName(record.request.reviewId)).create(record);
    },
    write(record) {
      durableRecord(root, reviewFileName(record.request.reviewId)).write(record);
    },
  };
}

export function fileOutcomeStore(directory: string): OutcomeStore {
  const root = join(directory, 'outcomes');
  return {
    read(reviewId) {
      return requireParsed(
        durableRecord(root, reviewFileName(reviewId)).read(),
        parseOutcome,
        'outcome'
      );
    },
    write(reviewId, record) {
      durableRecord(root, reviewFileName(reviewId)).write(record);
    },
  };
}

export function fileAuditStore(directory: string): AuditStore {
  const root = join(directory, 'audit');
  return {
    read(reviewId) {
      return (
        requireParsed(durableRecord(root, reviewFileName(reviewId)).read(), parseEvents, 'audit') ??
        []
      );
    },
    append(reviewId, event) {
      const record = durableRecord(root, reviewFileName(reviewId));
      const current = requireParsed(record.read(), parseEvents, 'audit') ?? [];
      const next = [...current, event];
      record.write(next);
      return next;
    },
  };
}
