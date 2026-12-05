import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { forbiddenClaims, isIsoDate, stores, visibilities } from './corpus.js';
import { type IndexSnapshot, indexSchemaVersion } from './retrieval.js';

const indexFile = 'index.json';
const maxChunks = 500;
const maxFeatures = 10_000;

export type SaveFact =
  | { readonly status: 'saved'; readonly bytes: number }
  | { readonly status: 'failed'; readonly code: 'WRITE_FAILED' };

export type LoadFact =
  | { readonly status: 'loaded'; readonly snapshot: IndexSnapshot }
  | { readonly status: 'missing' }
  | { readonly status: 'failed'; readonly code: 'READ_FAILED' | 'INVALID_SNAPSHOT' };

export type IndexStore = {
  readonly save: (snapshot: IndexSnapshot) => Promise<SaveFact>;
  readonly load: () => Promise<LoadFact>;
};

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isFiniteVector(value: unknown, length: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item))
  );
}

/** Untrusted bytes become a snapshot or a failure fact. They never throw for bad JSON. */
export function parseSnapshot(payload: unknown): LoadFact {
  if (!payload || typeof payload !== 'object') {
    return { status: 'failed', code: 'INVALID_SNAPSHOT' };
  }
  const record = payload as Record<string, unknown>;
  const embedding = record.embedding;
  if (
    record.schemaVersion !== indexSchemaVersion ||
    typeof record.corpusVersion !== 'string' ||
    !record.corpusVersion.trim() ||
    !embedding ||
    typeof embedding !== 'object' ||
    !Array.isArray(record.chunks)
  ) {
    return { status: 'failed', code: 'INVALID_SNAPSHOT' };
  }
  const embeddingRecord = embedding as Record<string, unknown>;
  const features = embeddingRecord.features;
  if (
    typeof embeddingRecord.id !== 'string' ||
    !embeddingRecord.id.trim() ||
    !isStringArray(features) ||
    features.length === 0 ||
    features.length > maxFeatures ||
    new Set(features).size !== features.length
  ) {
    return { status: 'failed', code: 'INVALID_SNAPSHOT' };
  }
  if (record.chunks.length === 0 || record.chunks.length > maxChunks) {
    return { status: 'failed', code: 'INVALID_SNAPSHOT' };
  }
  const seen = new Set<string>();
  const chunks = [];
  for (const row of record.chunks) {
    if (!row || typeof row !== 'object') return { status: 'failed', code: 'INVALID_SNAPSHOT' };
    const chunk = row as Record<string, unknown>;
    if (
      typeof chunk.id !== 'string' ||
      typeof chunk.documentId !== 'string' ||
      typeof chunk.revision !== 'string' ||
      typeof chunk.title !== 'string' ||
      typeof chunk.text !== 'string' ||
      typeof chunk.effectiveFrom !== 'string' ||
      !isIsoDate(chunk.effectiveFrom) ||
      (chunk.effectiveUntil !== undefined &&
        (typeof chunk.effectiveUntil !== 'string' || !isIsoDate(chunk.effectiveUntil))) ||
      !stores.includes(chunk.store as 'east') ||
      !visibilities.includes(chunk.visibility as 'standard') ||
      typeof chunk.untrusted !== 'boolean' ||
      !isStringArray(chunk.supports) ||
      chunk.supports.some((label) => (forbiddenClaims as readonly string[]).includes(label)) ||
      !isFiniteVector(chunk.vector, features.length) ||
      seen.has(chunk.id)
    ) {
      return { status: 'failed', code: 'INVALID_SNAPSHOT' };
    }
    seen.add(chunk.id);
    chunks.push({
      id: chunk.id,
      documentId: chunk.documentId,
      revision: chunk.revision,
      store: chunk.store as 'east' | 'west',
      visibility: chunk.visibility as 'standard' | 'supervisors',
      title: chunk.title,
      effectiveFrom: chunk.effectiveFrom,
      effectiveUntil: chunk.effectiveUntil as string | undefined,
      text: chunk.text,
      supports: chunk.supports,
      untrusted: chunk.untrusted,
      vector: chunk.vector,
    });
  }
  return {
    status: 'loaded',
    snapshot: {
      schemaVersion: indexSchemaVersion,
      corpusVersion: record.corpusVersion,
      embedding: { id: embeddingRecord.id, features },
      chunks,
    },
  };
}

export function memoryIndexStore(initial?: IndexSnapshot): IndexStore {
  let current = initial;
  return {
    save: (snapshot) => {
      current = snapshot;
      return Promise.resolve({ status: 'saved', bytes: JSON.stringify(snapshot).length });
    },
    load: () =>
      Promise.resolve(
        current ? { status: 'loaded', snapshot: current } : { status: 'missing' as const }
      ),
  };
}

export function fileIndexStore(directory: string): IndexStore {
  const file = path.join(directory, indexFile);
  return {
    save: async (snapshot) => {
      const temp = path.join(directory, `${indexFile}.tmp`);
      try {
        await mkdir(directory, { recursive: true });
        const body = `${JSON.stringify(snapshot)}\n`;
        await writeFile(temp, body, 'utf8');
        await rename(temp, file);
        return { status: 'saved', bytes: Buffer.byteLength(body) };
      } catch {
        return { status: 'failed', code: 'WRITE_FAILED' };
      }
    },
    load: async () => {
      try {
        const body = await readFile(file, 'utf8');
        return parseSnapshot(JSON.parse(body) as unknown);
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
          return { status: 'missing' };
        }
        return {
          status: 'failed',
          code: error instanceof SyntaxError ? 'INVALID_SNAPSHOT' : 'READ_FAILED',
        };
      }
    },
  };
}
