import { afterEach, describe, expect, it, vi } from 'vitest';
import { readWithDeadline } from './read-with-deadline.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('readWithDeadline', () => {
  it.each(['expired', 'cancelled'] as const)(
    'does not dispatch a queued %s read',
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

  it('leaves an on-time adapter failure unchanged', async () => {
    const error = new Error('adapter failed');
    const read = () => Promise.reject(error);
    await expect(readWithDeadline(new AbortController().signal, 1000, read)).rejects.toBe(error);
  });
});
