import { readWithDeadline } from '../retail-analyst/read-with-deadline.js';
import type { DataPort } from './evidence.js';

const readTimeoutMs = 1000;

export function boundedDataPort(adapter: DataPort): DataPort {
  return (source, scope, signal) =>
    readWithDeadline(signal, readTimeoutMs, (portSignal) =>
      adapter(source, structuredClone(scope), portSignal)
    );
}
