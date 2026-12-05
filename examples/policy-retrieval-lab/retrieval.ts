import {
  type Chunk,
  isIsoDate,
  type Role,
  roles,
  type Store,
  stores,
  visibilities,
} from './corpus.js';
import { deterministicEmbeddingId, type Embed } from './embeddings.js';
import { contentWords } from './text.js';

export const indexSchemaVersion = 1 as const;
export const denseScoreCutoff = 0.2;
export const retrievalModes = ['lexical', 'dense'] as const;
export type RetrievalMode = (typeof retrievalModes)[number];

export type IndexedChunk = Chunk & { readonly vector: readonly number[] };

export type IndexSnapshot = {
  readonly schemaVersion: typeof indexSchemaVersion;
  readonly corpusVersion: string;
  readonly embedding: { readonly id: string; readonly features: readonly string[] };
  readonly chunks: readonly IndexedChunk[];
};

export type Scope = {
  readonly store: Store;
  readonly role: Role;
  readonly asOf: string;
};

export type RankedHit = {
  readonly id: string;
  readonly score: number;
  readonly chunk: IndexedChunk;
};

export type SearchFailureCode =
  | 'ABORTED'
  | 'EMBEDDINGS_FAILED'
  | 'INVALID_SCOPE'
  | 'INVALID_INDEX'
  | 'INVALID_REQUEST';

export type SearchResult =
  | {
      readonly status: 'ready';
      readonly hits: readonly RankedHit[];
      readonly eligibleIds: readonly string[];
      readonly embeddedTexts: readonly string[];
    }
  | { readonly status: 'failed'; readonly code: SearchFailureCode };

export function isAuthorized(chunk: Chunk, scope: Scope): boolean {
  if (!isIsoDate(scope.asOf) || !stores.includes(scope.store) || !roles.includes(scope.role)) {
    return false;
  }
  return (
    chunk.store === scope.store &&
    (chunk.visibility === 'standard' || scope.role === 'supervisor') &&
    chunk.effectiveFrom <= scope.asOf &&
    (chunk.effectiveUntil === undefined || scope.asOf < chunk.effectiveUntil)
  );
}

export function selectEligible(
  snapshot: IndexSnapshot,
  scope: Scope
):
  | { readonly status: 'ready'; readonly chunks: readonly IndexedChunk[] }
  | {
      readonly status: 'failed';
      readonly code: 'INVALID_SCOPE' | 'INVALID_INDEX';
    } {
  if (!isIsoDate(scope.asOf) || !stores.includes(scope.store) || !roles.includes(scope.role)) {
    return { status: 'failed', code: 'INVALID_SCOPE' };
  }
  if (
    snapshot.schemaVersion !== indexSchemaVersion ||
    snapshot.embedding.features.length === 0 ||
    snapshot.chunks.some(
      (chunk) =>
        !stores.includes(chunk.store) ||
        !visibilities.includes(chunk.visibility) ||
        chunk.vector.length !== snapshot.embedding.features.length ||
        chunk.vector.some((value) => !Number.isFinite(value))
    )
  ) {
    return { status: 'failed', code: 'INVALID_INDEX' };
  }
  return {
    status: 'ready',
    chunks: snapshot.chunks.filter((chunk) => isAuthorized(chunk, scope)),
  };
}

function lexicalScores(query: string, chunks: readonly IndexedChunk[]): number[] {
  const terms = [...new Set(contentWords(query))];
  const tokens = chunks.map((chunk) => contentWords(chunk.text));
  const weights = terms.map((term) =>
    Math.log1p(tokens.length / (1 + tokens.filter((row) => row.includes(term)).length))
  );
  return tokens.map((row) => {
    const overlap = terms.filter((term) => row.includes(term)).length;
    if (overlap < 2) return 0;
    return terms.reduce(
      (total, term, index) => total + (row.includes(term) ? weights[index] : 0),
      0
    );
  });
}

function cosine(left: readonly number[], right: readonly number[]): number {
  if (left.length !== right.length || left.length === 0) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const leftValue = left[index] ?? 0;
    const rightValue = right[index] ?? 0;
    dot += leftValue * rightValue;
    leftNorm += leftValue * leftValue;
    rightNorm += rightValue * rightValue;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

function topHits(
  chunks: readonly IndexedChunk[],
  scores: readonly number[],
  k: number,
  keep: (score: number) => boolean
): RankedHit[] {
  return chunks
    .map((chunk, index) => ({ id: chunk.id, score: scores[index] ?? 0, chunk }))
    .filter((hit) => keep(hit.score))
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
    .slice(0, k);
}

export function assembleSnapshot(
  corpusVersion: string,
  chunks: readonly Chunk[],
  embedding: { readonly id: string; readonly features: readonly string[] },
  vectors: readonly (readonly number[])[]
):
  | { readonly status: 'ready'; readonly snapshot: IndexSnapshot }
  | {
      readonly status: 'rejected';
      readonly code: 'INVALID_VECTORS' | 'EMPTY';
      readonly detail: string;
    } {
  if (!corpusVersion.trim() || chunks.length === 0 || embedding.features.length === 0) {
    return { status: 'rejected', code: 'EMPTY', detail: 'snapshot' };
  }
  if (
    vectors.length !== chunks.length ||
    vectors.some(
      (vector) =>
        vector.length !== embedding.features.length ||
        vector.some((value) => !Number.isFinite(value))
    )
  ) {
    return { status: 'rejected', code: 'INVALID_VECTORS', detail: corpusVersion };
  }
  const indexed = chunks.map((chunk, index) => ({ ...chunk, vector: vectors[index] ?? [] }));
  return {
    status: 'ready',
    snapshot: {
      schemaVersion: indexSchemaVersion,
      corpusVersion,
      embedding: { id: embedding.id, features: [...embedding.features] },
      chunks: indexed.sort((left, right) => left.id.localeCompare(right.id)),
    },
  };
}

/**
 * Authorize before ranking. Dense retrieval embeds the question only when the stored
 * vectors came from the same adapter; otherwise it embeds eligible chunk text and never
 * the filtered-out revisions.
 */
export async function retrieve(
  snapshot: IndexSnapshot,
  scope: Scope,
  question: string,
  mode: RetrievalMode,
  k: number,
  embed: Embed | undefined,
  signal: AbortSignal
): Promise<SearchResult> {
  if (signal.aborted) return { status: 'failed', code: 'ABORTED' };
  if (!Number.isInteger(k) || k < 1 || k > 20 || question.trim().length === 0) {
    return { status: 'failed', code: 'INVALID_REQUEST' };
  }
  const eligible = selectEligible(snapshot, scope);
  if (eligible.status === 'failed') return eligible;
  const chunks = eligible.chunks;
  const eligibleIds = chunks.map((chunk) => chunk.id);
  if (chunks.length === 0) {
    return { status: 'ready', hits: [], eligibleIds, embeddedTexts: [] };
  }
  if (mode === 'lexical') {
    return {
      status: 'ready',
      hits: topHits(chunks, lexicalScores(question, chunks), k, (score) => score > 0),
      eligibleIds,
      embeddedTexts: [],
    };
  }
  if (!embed) return { status: 'failed', code: 'EMBEDDINGS_FAILED' };
  const stored = embed.id === snapshot.embedding.id && embed.id === deterministicEmbeddingId;
  const texts = stored ? [question] : [question, ...chunks.map((chunk) => chunk.text)];
  let embedded: Awaited<ReturnType<Embed['embed']>>;
  try {
    embedded = await embed.embed(texts, signal);
  } catch {
    return { status: 'failed', code: signal.aborted ? 'ABORTED' : 'EMBEDDINGS_FAILED' };
  }
  if (signal.aborted) return { status: 'failed', code: 'ABORTED' };
  if (embedded.status !== 'ready' || embedded.vectors.length !== texts.length) {
    return { status: 'failed', code: 'EMBEDDINGS_FAILED' };
  }
  const queryVector = embedded.vectors[0];
  const sectionVectors = stored ? chunks.map((chunk) => chunk.vector) : embedded.vectors.slice(1);
  if (
    !queryVector ||
    sectionVectors.length !== chunks.length ||
    sectionVectors.some((vector) => vector.length !== queryVector.length)
  ) {
    return { status: 'failed', code: 'EMBEDDINGS_FAILED' };
  }
  return {
    status: 'ready',
    hits: topHits(
      chunks,
      sectionVectors.map((vector) => cosine(queryVector, vector)),
      k,
      (score) => score >= denseScoreCutoff
    ),
    eligibleIds,
    embeddedTexts: texts,
  };
}
