import { join } from 'node:path';
import { durableRecord } from './durable-record.js';
import { reviewFileName } from './ids.js';
import type { ExecuteFact, LookupFact, RefundAttempt } from './outcome.js';
import { sameAttempt } from './outcome.js';
import type { RefundPort } from './ports.js';
import { isStore } from './types.js';

export const faultModes = [
  'none',
  'timeout-after-write',
  'lost-receipt',
  'provider-degraded',
] as const;
export type FaultMode = (typeof faultModes)[number];

type StoredReceipt = {
  readonly attempt: RefundAttempt;
  readonly providerRef: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseAttempt(value: unknown): RefundAttempt | null {
  if (!isRecord(value) || !isStore(value.store)) return null;
  const attemptId = typeof value.attemptId === 'string' ? value.attemptId : '';
  const reviewId = typeof value.reviewId === 'string' ? value.reviewId : '';
  const ticketId = typeof value.ticketId === 'string' ? value.ticketId : '';
  const amountCents = value.amountCents;
  if (
    attemptId !== `attempt:${reviewId}` ||
    value.currency !== 'USD' ||
    value.adapterGeneration !== 1 ||
    typeof amountCents !== 'number' ||
    !Number.isSafeInteger(amountCents)
  ) {
    return null;
  }
  return {
    attemptId,
    reviewId,
    ticketId,
    store: value.store,
    amountCents,
    currency: 'USD',
    adapterGeneration: 1,
  };
}

function parseReceipt(value: unknown): StoredReceipt | null {
  if (!isRecord(value) || typeof value.providerRef !== 'string') return null;
  const attempt = parseAttempt(value.attempt);
  if (!attempt || value.providerRef !== `sim:${attempt.attemptId}`) return null;
  return { attempt, providerRef: value.providerRef };
}

function readWrites(directory: string): number {
  const value = durableRecord(directory, 'writes.json').read();
  if (value === null) return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('Corrupt provider write count');
  }
  return value;
}

/**
 * Host-owned simulated refund adapter. A claim without a readable receipt stays
 * unavailable. Lookup never submits. Faults are local and are not a payment provider.
 * The raw provider body is intentionally not part of any returned fact.
 */
export function createRefundAdapter(directory: string, fault: FaultMode): RefundPort {
  const claims = join(directory, 'adapter');
  const provider = join(directory, 'provider');

  function storedReceipt(attempt: RefundAttempt): StoredReceipt | null {
    const parsed = parseReceipt(durableRecord(provider, reviewFileName(attempt.reviewId)).read());
    if (!parsed || !sameAttempt(parsed.attempt, attempt)) return null;
    return parsed;
  }

  function claimed(attempt: RefundAttempt): RefundAttempt | null {
    const value = durableRecord(claims, reviewFileName(attempt.reviewId)).read();
    if (value === null) return null;
    const parsed = parseAttempt(value);
    if (!parsed || !sameAttempt(parsed, attempt))
      throw new Error('Attempt claim does not match the approval');
    return parsed;
  }

  return {
    probe() {
      if (fault === 'provider-degraded') {
        return { status: 'degraded', code: 'PROVIDER_UNAVAILABLE' };
      }
      return { status: 'ready' };
    },
    execute(attempt): ExecuteFact {
      if (fault !== 'lost-receipt') {
        const existing = storedReceipt(attempt);
        if (existing) return { status: 'accepted', providerRef: existing.providerRef };
      }
      if (claimed(attempt)) return { status: 'unavailable' };
      if (!durableRecord(claims, reviewFileName(attempt.reviewId)).create(attempt)) {
        return { status: 'unavailable' };
      }
      const writes = durableRecord(provider, 'writes.json');
      writes.write(readWrites(provider) + 1);
      if (fault === 'lost-receipt') return { status: 'timeout' };
      const providerRef = `sim:${attempt.attemptId}`;
      const created = durableRecord(provider, reviewFileName(attempt.reviewId)).create({
        attempt,
        providerRef,
      });
      if (!created) throw new Error('Provider receipt already exists');
      if (fault === 'timeout-after-write') return { status: 'timeout' };
      return { status: 'accepted', providerRef };
    },
    lookup(attempt): LookupFact {
      if (fault === 'lost-receipt') return { status: 'unavailable' };
      const existing = storedReceipt(attempt);
      if (!existing) return { status: 'unavailable' };
      return { status: 'found', providerRef: existing.providerRef };
    },
    writes() {
      return readWrites(provider);
    },
  };
}
