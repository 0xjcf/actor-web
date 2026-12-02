import type { Advisory, Evidence } from './evidence.js';

export const ANALYST_LIVE_PATH = '/__retail-analyst/live';
export const ANALYST_STREAM_TYPE = 'application/x-ndjson';
export const ANALYST_STREAM_MAX_BYTES = 64 * 1024;

type ProviderReceipt = { callId: string; durationMs: number; upstreamStatus?: number };

export type LessonEvent =
  | { type: 'facts'; facts: Evidence }
  | {
      type: 'requested';
      provider: string;
      model: string;
      callId: string;
      system?: string;
      assignment?: string;
      tools: readonly string[];
    }
  | (ProviderReceipt & { type: 'returned' })
  | (ProviderReceipt & { type: 'provider-failed'; code: string })
  | { type: 'validated'; validator: string; revision: string; passed: boolean }
  | { type: 'complete'; advisory: Advisory; modelCalls: number; toolCalls: number }
  | { type: 'failed'; message: string };
