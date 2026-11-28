import { ingestDocuments, type SourceDocument } from './corpus.js';
import { type DeterministicEmbedder, fitDeterministicEmbedder } from './embeddings.js';
import { assembleSnapshot, type IndexSnapshot } from './retrieval.js';

export type BuildResult =
  | {
      readonly status: 'ready';
      readonly snapshot: IndexSnapshot;
      readonly embedder: DeterministicEmbedder;
    }
  | { readonly status: 'rejected'; readonly code: string; readonly detail: string };

/** Ingest host documents, then attach vectors from the deterministic adapter. */
export function buildOfflineIndex(
  corpusVersion: string,
  documents: readonly SourceDocument[]
): BuildResult {
  const ingested = ingestDocuments(documents);
  if (ingested.status === 'rejected') return ingested;
  const embedder = fitDeterministicEmbedder(ingested.chunks.map((chunk) => chunk.text));
  if (embedder.features.length === 0) {
    return { status: 'rejected', code: 'EMPTY', detail: 'features' };
  }
  const assembled = assembleSnapshot(
    corpusVersion,
    ingested.chunks,
    { id: embedder.id, features: embedder.features },
    ingested.chunks.map((chunk) => embedder.vector(chunk.text))
  );
  if (assembled.status === 'rejected') return assembled;
  return { status: 'ready', snapshot: assembled.snapshot, embedder };
}
