import type { Store } from './types.js';

const reviewIdPattern = /^review:(east|west):[A-Z]-\d{3}$/;
const ticketIdPattern = /^[A-Z]-\d{3}$/;

export function isTicketId(value: unknown): value is string {
  return typeof value === 'string' && ticketIdPattern.test(value);
}

export function isReviewId(value: unknown): value is string {
  return typeof value === 'string' && reviewIdPattern.test(value);
}

/** One review per store and ticket. The caller does not choose this id. */
export function reviewIdFor(store: Store, ticketId: string): string {
  const reviewId = `review:${store}:${ticketId}`;
  if (!isReviewId(reviewId)) throw new Error('Invalid review id');
  return reviewId;
}

export function reviewFileName(reviewId: string): string {
  if (!isReviewId(reviewId)) throw new Error('Invalid review id');
  return `${reviewId.replaceAll(':', '_')}.json`;
}

export function attemptIdFor(reviewId: string): string {
  if (!isReviewId(reviewId)) throw new Error('Invalid review id');
  return `attempt:${reviewId}`;
}
