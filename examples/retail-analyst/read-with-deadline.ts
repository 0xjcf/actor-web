import { AgentRunnerError } from '@actor-web/agent';

/** Example-local deadline; it rejects late results without claiming the adapter stopped. */
export async function readWithDeadline<T>(
  signal: AbortSignal,
  timeoutMs: number,
  read: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const aborted = () =>
    new AgentRunnerError('RUN_ABORTED', 'The read was cancelled.', signal.reason);
  if (signal.aborted) throw aborted();

  const deadline = performance.now() + timeoutMs;
  const controller = new AbortController();
  const timedOut = () => new AgentRunnerError('DATA_TIMEOUT', 'The data read timed out.');
  let onAbort = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => {
      reject(aborted());
      controller.abort(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      const failure = timedOut();
      reject(failure);
      controller.abort(failure);
    }, timeoutMs);
  });
  function checkDeadline() {
    if (signal.aborted) throw aborted();
    if (performance.now() >= deadline) {
      const failure = timedOut();
      controller.abort(failure);
      throw failure;
    }
  }
  try {
    const pending = Promise.resolve().then(() => {
      checkDeadline();
      return read(controller.signal);
    });
    const value = await Promise.race([pending, interrupted]);
    checkDeadline();
    return value;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
