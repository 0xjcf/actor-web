import type { JsonValue } from '@actor-web/runtime';
import { snapshotJson } from './runner-json.js';

/** Allocate once per assignment, including any host preparation before model admission.
 * Only explicitly accepted JSON values are retained; nothing is sent to the model or trace.
 * The application owns authorization, retention bounds, and acceptance (including cancellation).
 */
export function createRunObservations<Key extends string, Value extends JsonValue>() {
  const attempted = new Set<Key>();
  const counts = { host: 0, model: 0 };
  const observations: Value[] = [];
  return {
    /** Charge the attempt before I/O; call the returned function only after validation. */
    attempt(key: Key, origin: 'host' | 'model') {
      attempted.add(key);
      counts[origin]++;
      let accepted = false;
      return (value: Value): void => {
        if (accepted) throw new Error('This attempt already has an observation.');
        observations.push(snapshotJson(value, Number.MAX_SAFE_INTEGER).value);
        accepted = true;
      };
    },
    hasAttempted(key: Key) {
      return attempted.has(key);
    },
    countAttempts(origin?: 'host' | 'model') {
      return origin === undefined ? counts.host + counts.model : counts[origin];
    },
    /** Detached, in acceptance order (which can differ from attempt order). */
    get observations() {
      return structuredClone(observations);
    },
  };
}
