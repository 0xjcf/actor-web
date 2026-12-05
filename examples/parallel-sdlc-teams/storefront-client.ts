import { ok, refuse } from './definitions.js';
import { isRecord, type ReviewTask } from './storefront-host-contract.js';

/** Host/transport boundary. Never substitute a scripted verdict for a failed live call. */
export async function requestLocalReview(task: ReviewTask) {
  try {
    const response = await fetch('/__sdlc/review', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(task),
      signal: AbortSignal.timeout(33_000),
      credentials: 'omit',
    });
    const body: unknown = await response.json();
    if (response.ok) return ok(body);
    if (isRecord(body) && isRecord(body.error)) {
      const attempt =
        typeof body.callId === 'string'
          ? `${body.model} · ${body.callId} · ${body.elapsedMs} ms`
          : 'No confirmed model dispatch';
      const verdict = isRecord(body.modelOutput)
        ? ` · model: ${body.modelOutput.decision}: ${body.modelOutput.reason} [${JSON.stringify(body.modelOutput.citations)}]`
        : '';
      return refuse(`${body.error.code}: ${body.error.message} · ${attempt}${verdict}`);
    }
    return refuse(`REVIEW_HOST_HTTP_${response.status}`);
  } catch {
    return refuse('REVIEW_HOST_UNAVAILABLE: run the configured local examples dev server.');
  }
}
