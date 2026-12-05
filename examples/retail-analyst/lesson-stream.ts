import {
  ANALYST_LIVE_PATH,
  ANALYST_STREAM_MAX_BYTES,
  ANALYST_STREAM_TYPE,
  type LessonEvent,
} from './lesson-events.js';

export async function streamLiveLesson(observe: (event: LessonEvent) => void, signal: AbortSignal) {
  const response = await fetch(ANALYST_LIVE_PATH, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    signal,
  });
  if (response.status === 429) throw new Error('Another live Analyst run is active.');
  if (response.status === 503) throw new Error('Check the gallery’s local model configuration.');
  if (
    !response.ok ||
    !response.headers.get('content-type')?.startsWith(ANALYST_STREAM_TYPE) ||
    !response.body
  ) {
    throw new Error('Live mode needs the local pnpm examples dev server.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let bytes = 0;
  let terminal: LessonEvent | undefined;
  let finished = false;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > ANALYST_STREAM_MAX_BYTES)
        throw new Error('The lesson stream exceeded its limit.');
      pending += decoder.decode(part.value, { stream: true });
      let newline = pending.indexOf('\n');
      while (newline >= 0) {
        if (terminal) throw new Error('Unexpected data after the final lesson event.');
        const event = JSON.parse(pending.slice(0, newline)) as LessonEvent;
        pending = pending.slice(newline + 1);
        if (event.type === 'failed' || event.type === 'complete') terminal = event;
        else observe(event);
        newline = pending.indexOf('\n');
      }
    }
    finished = true;
    if (pending + decoder.decode() || !terminal) throw new Error('The live lesson ended early.');
    observe(terminal);
  } finally {
    if (!finished) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
