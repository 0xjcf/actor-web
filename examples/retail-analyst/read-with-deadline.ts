import { AgentRunnerError } from '@actor-web/agent/runner';

/** Reject late results, including when the timer hasn't run yet. This does not establish settlement. */
export async function readWithDeadline<T>(
  signal: AbortSignal,
  timeoutMs: number,
  read: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const until = performance.now() + timeoutMs;
  const control = new AbortController();
  const aborted = () =>
    new AgentRunnerError('RUN_ABORTED', 'The read was cancelled.', signal.reason);
  const timedOut = () => new AgentRunnerError('DATA_TIMEOUT', 'The data read timed out.');
  if (signal.aborted) throw aborted();

  let onAbort = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => {
      reject(aborted());
      control.abort(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      reject(timedOut());
      control.abort();
    }, timeoutMs);
  });
  function checkDeadline() {
    if (signal.aborted) throw aborted();
    if (performance.now() >= until) {
      control.abort();
      throw timedOut();
    }
  }
  try {
    const pending = Promise.resolve().then(() => {
      checkDeadline();
      return read(control.signal);
    });
    const value = await Promise.race([pending, interrupted]);
    checkDeadline();
    return value;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
