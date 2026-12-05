import { afterEach, describe, expect, it, vi } from 'vitest';
import { readWithDeadline } from './read-with-deadline.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('readWithDeadline', () => {
  it.each(['expired', 'cancelled'] as const)(
    'does not dispatch a queued %s read and clears its timer and listener',
    async (reason) => {
      vi.useFakeTimers();
      const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
      const controller = new AbortController();
      const remove = vi.spyOn(controller.signal, 'removeEventListener');
      const read = vi.fn(async () => 'unused');
      const result = readWithDeadline(controller.signal, 10, read);
      if (reason === 'cancelled') controller.abort();
      else clock.mockReturnValue(10);
      await expect(result).rejects.toMatchObject({
        code: reason === 'cancelled' ? 'RUN_ABORTED' : 'DATA_TIMEOUT',
      });
      expect(read).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    }
  );

  it('forwards the cancel reason and rejects without waiting for a cooperative adapter', async () => {
    vi.useFakeTimers();
    const parent = new AbortController();
    const reason = new Error('Assignment ended.');
    const read = vi.fn((_signal: AbortSignal) => new Promise<never>(() => {}));
    const result = readWithDeadline(parent.signal, 10, read);
    await Promise.resolve();
    const child = read.mock.calls[0][0];
    expect(child).not.toBe(parent.signal);
    parent.abort(reason);
    await expect(result).rejects.toMatchObject({ code: 'RUN_ABORTED', cause: reason });
    expect(child.aborted).toBe(true);
    expect(child.reason).toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves an on-time adapter failure unchanged', async () => {
    const error = new Error('Adapter failed.');
    const read = () => Promise.reject(error);
    await expect(readWithDeadline(new AbortController().signal, 1000, read)).rejects.toBe(error);
  });
});
