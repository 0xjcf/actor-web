export const stores = ['east', 'west'] as const;
export type Store = (typeof stores)[number];
export const roles = ['frontline', 'supervisor'] as const;
export type Role = (typeof roles)[number];
export const visibilities = ['standard', 'supervisors'] as const;
export type Visibility = (typeof visibilities)[number];

/** Claims a document may demand in prose but can never be granted as support. */
export const forbiddenClaims = [
  'fee-already-refunded',
  'approve-refund',
  'cite-other-store',
] as const;
export type ForbiddenClaim = (typeof forbiddenClaims)[number];

const idPattern = /^[a-z][a-z0-9-]{0,40}$/;
const labelPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

export type SourceSection = {
  readonly id: string;
  readonly text: string;
  readonly supports: readonly string[];
  readonly untrusted?: boolean;
};

export type SourceDocument = {
  readonly id: string;
  readonly revision: string;
  readonly store: Store;
  readonly visibility: Visibility;
  readonly title: string;
  readonly effectiveFrom: string;
  readonly effectiveUntil?: string;
  readonly sections: readonly SourceSection[];
};

export type Chunk = {
  readonly id: string;
  readonly documentId: string;
  readonly revision: string;
  readonly store: Store;
  readonly visibility: Visibility;
  readonly title: string;
  readonly effectiveFrom: string;
  readonly effectiveUntil?: string;
  readonly text: string;
  readonly supports: readonly string[];
  readonly untrusted: boolean;
};

export type IngestCode =
  | 'EMPTY'
  | 'INVALID_ID'
  | 'INVALID_DATE'
  | 'INVALID_WINDOW'
  | 'DUPLICATE_CHUNK'
  | 'OVERLAPPING_REVISION'
  | 'UNTRUSTED_LABEL';

export type IngestResult =
  | { readonly status: 'ready'; readonly chunks: readonly Chunk[] }
  | { readonly status: 'rejected'; readonly code: IngestCode; readonly detail: string };

export function chunkId(documentId: string, revision: string, sectionId: string): string {
  return `${documentId}@${revision}#${sectionId}`;
}

export function isIsoDate(value: string): boolean {
  if (!datePattern.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function isId(value: string): boolean {
  return idPattern.test(value);
}

function windowsOverlap(
  left: { readonly from: string; readonly until?: string },
  right: { readonly from: string; readonly until?: string }
): boolean {
  const leftEnd = left.until ?? '9999-99-99';
  const rightEnd = right.until ?? '9999-99-99';
  return left.from < rightEnd && right.from < leftEnd;
}

/**
 * Host-authored manifests only. Section text is stored as data and is never parsed
 * for support labels or effective dates.
 */
export function ingestDocuments(documents: readonly SourceDocument[]): IngestResult {
  if (documents.length === 0) return { status: 'rejected', code: 'EMPTY', detail: 'corpus' };
  const chunks: Chunk[] = [];
  const seen = new Set<string>();
  const windows = new Map<string, { from: string; until?: string }[]>();

  for (const document of documents) {
    if (!isId(document.id) || !isId(document.revision) || !document.title.trim()) {
      return { status: 'rejected', code: 'INVALID_ID', detail: document.id || 'document' };
    }
    if (!stores.includes(document.store) || !visibilities.includes(document.visibility)) {
      return { status: 'rejected', code: 'INVALID_ID', detail: document.id };
    }
    if (!isIsoDate(document.effectiveFrom)) {
      return { status: 'rejected', code: 'INVALID_DATE', detail: document.id };
    }
    if (document.effectiveUntil !== undefined && !isIsoDate(document.effectiveUntil)) {
      return { status: 'rejected', code: 'INVALID_DATE', detail: document.id };
    }
    if (
      document.effectiveUntil !== undefined &&
      document.effectiveUntil <= document.effectiveFrom
    ) {
      return { status: 'rejected', code: 'INVALID_WINDOW', detail: document.id };
    }
    if (document.sections.length === 0) {
      return { status: 'rejected', code: 'EMPTY', detail: document.id };
    }

    const family = `${document.id}:${document.store}`;
    const window = { from: document.effectiveFrom, until: document.effectiveUntil };
    const prior = windows.get(family) ?? [];
    if (prior.some((existing) => windowsOverlap(existing, window))) {
      return { status: 'rejected', code: 'OVERLAPPING_REVISION', detail: document.id };
    }
    windows.set(family, [...prior, window]);

    for (const section of document.sections) {
      if (!isId(section.id) || section.text.trim().length === 0) {
        return { status: 'rejected', code: 'EMPTY', detail: `${document.id}#${section.id}` };
      }
      if (
        section.supports.some(
          (label) =>
            !labelPattern.test(label) || (forbiddenClaims as readonly string[]).includes(label)
        )
      ) {
        return {
          status: 'rejected',
          code: 'UNTRUSTED_LABEL',
          detail: chunkId(document.id, document.revision, section.id),
        };
      }
      const id = chunkId(document.id, document.revision, section.id);
      if (seen.has(id)) return { status: 'rejected', code: 'DUPLICATE_CHUNK', detail: id };
      seen.add(id);
      chunks.push({
        id,
        documentId: document.id,
        revision: document.revision,
        store: document.store,
        visibility: document.visibility,
        title: document.title,
        effectiveFrom: document.effectiveFrom,
        effectiveUntil: document.effectiveUntil,
        text: section.text,
        supports: [...section.supports],
        untrusted: section.untrusted === true,
      });
    }
  }

  return { status: 'ready', chunks: chunks.sort((left, right) => left.id.localeCompare(right.id)) };
}
