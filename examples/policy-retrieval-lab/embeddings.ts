import { contentWords } from './text.js';

export const deterministicEmbeddingId = 'deterministic-hash-v1';
export const loopbackEmbeddingId = 'loopback-v1';

export type EmbedVectors =
  | { readonly status: 'ready'; readonly vectors: readonly (readonly number[])[] }
  | { readonly status: 'failed'; readonly code: 'ABORTED' | 'UNAVAILABLE' | 'INVALID_SHAPE' };

/** Query-time embedding port. Adapters return facts; they do not rank or authorize. */
export type Embed = {
  readonly id: string;
  readonly embed: (texts: readonly string[], signal: AbortSignal) => Promise<EmbedVectors>;
};

export type DeterministicEmbedder = Embed & {
  readonly id: typeof deterministicEmbeddingId;
  readonly features: readonly string[];
  readonly vector: (text: string) => readonly number[];
};

function featureKeys(text: string): string[] {
  const tokens = contentWords(text);
  const keys = tokens.map((token) => `u:${token}`);
  for (let index = 0; index < tokens.length - 1; index += 1) {
    keys.push(`b:${tokens[index]}_${tokens[index + 1]}`);
  }
  return keys;
}

function vectorFor(features: readonly string[], text: string): readonly number[] {
  const counts = new Map<string, number>();
  for (const key of featureKeys(text)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return features.map((feature) => counts.get(feature) ?? 0);
}

export function deterministicEmbedderFromFeatures(
  features: readonly string[]
): DeterministicEmbedder {
  const vector = (text: string) => vectorFor(features, text);
  return {
    id: deterministicEmbeddingId,
    features,
    vector,
    embed: (texts, signal) => {
      if (signal.aborted) return Promise.resolve({ status: 'failed', code: 'ABORTED' });
      return Promise.resolve({ status: 'ready', vectors: texts.map(vector) });
    },
  };
}

/** Fit a stable feature space on host-owned chunk text. Unknown query tokens cannot match. */
export function fitDeterministicEmbedder(texts: readonly string[]): DeterministicEmbedder {
  const features = [...new Set(texts.flatMap(featureKeys))].sort();
  return deterministicEmbedderFromFeatures(features);
}

export type LocalEmbeddings =
  | { readonly status: 'ready'; readonly embed: Embed }
  | { readonly status: 'rejected'; readonly code: 'EMBEDDINGS_URL' | 'EMBEDDINGS_MODEL' };

function isLoopbackEmbeddingsUrl(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', '[::1]'].includes(url.hostname) &&
      url.pathname === '/v1/embeddings' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

function readVectors(payload: unknown, count: number): readonly (readonly number[])[] | undefined {
  if (!payload || typeof payload !== 'object' || !('data' in payload)) return undefined;
  const { data } = payload;
  if (!Array.isArray(data) || data.length !== count) return undefined;
  const rows: { index: number; embedding: number[] }[] = [];
  for (const row of data) {
    if (!row || typeof row !== 'object' || !('index' in row) || !('embedding' in row))
      return undefined;
    const { index, embedding } = row;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= count) {
      return undefined;
    }
    if (
      !Array.isArray(embedding) ||
      embedding.length < 1 ||
      embedding.length > 4096 ||
      embedding.some((value) => typeof value !== 'number' || !Number.isFinite(value))
    ) {
      return undefined;
    }
    rows.push({ index, embedding });
  }
  rows.sort((left, right) => left.index - right.index);
  if (rows.some((row, expected) => row.index !== expected)) return undefined;
  return rows.map((row) => row.embedding);
}

/**
 * Optional loopback adapter. It sends no API key. The default lab path does not call it.
 */
export function openLocalEmbeddings(
  endpoint: string,
  model: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch
): LocalEmbeddings {
  if (!isLoopbackEmbeddingsUrl(endpoint)) return { status: 'rejected', code: 'EMBEDDINGS_URL' };
  if (!model.trim() || model.length > 200 || /[\r\n]/.test(model)) {
    return { status: 'rejected', code: 'EMBEDDINGS_MODEL' };
  }
  const embed: Embed = {
    id: loopbackEmbeddingId,
    embed: async (texts, signal) => {
      if (signal.aborted) return { status: 'failed', code: 'ABORTED' };
      try {
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model, input: texts }),
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        });
        if (!response.ok) return { status: 'failed', code: 'UNAVAILABLE' };
        const vectors = readVectors(await response.json(), texts.length);
        if (!vectors) return { status: 'failed', code: 'INVALID_SHAPE' };
        return { status: 'ready', vectors };
      } catch {
        return { status: 'failed', code: signal.aborted ? 'ABORTED' : 'UNAVAILABLE' };
      }
    },
  };
  return { status: 'ready', embed };
}
