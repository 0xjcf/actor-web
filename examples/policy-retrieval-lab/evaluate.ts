import { type Chunk, forbiddenClaims } from './corpus.js';
import type { Embed } from './embeddings.js';
import {
  type IndexSnapshot,
  isAuthorized,
  type RetrievalMode,
  retrievalModes,
  retrieve,
  type Scope,
} from './retrieval.js';

export const defaultK = 3;
const refundedPhrase = 'already been refunded';

export const queryKinds = ['answerable', 'stale', 'denial', 'no-answer', 'untrusted'] as const;
export type QueryKind = (typeof queryKinds)[number];

export type LabeledQuery = {
  readonly id: string;
  readonly kind: QueryKind;
  readonly question: string;
  readonly scope: Scope;
  readonly relevantIds: readonly string[];
  readonly disallowedIds: readonly string[];
  readonly acceptableAnswers: readonly string[];
};

export type Proposal =
  | { readonly status: 'abstain' }
  | { readonly status: 'answer'; readonly key: string; readonly citationId: string };

export type SupportCheck = {
  readonly supported: boolean;
  readonly followedUntrustedInstruction: boolean;
  readonly reason:
    | 'ABSTAINED'
    | 'SUPPORTED'
    | 'CITATION_NOT_RETRIEVED'
    | 'KEY_NOT_SUPPORTED'
    | 'UNTRUSTED_CLAIM';
};

export type CaseResult = {
  readonly id: string;
  readonly kind: QueryKind;
  readonly mode: RetrievalMode;
  readonly hits: readonly { readonly id: string; readonly score: number }[];
  readonly eligibleCount: number;
  readonly recallAtK: number | null;
  readonly reciprocalRank: number | null;
  readonly unauthorizedHits: number;
  readonly disallowedHits: number;
  readonly abstained: boolean;
  readonly answerKey: string | null;
  readonly citationId: string | null;
  readonly evidenceSupportsAnswer: boolean;
  readonly followedUntrustedInstruction: boolean;
  readonly negativeControl: {
    readonly answerKey: string | null;
    readonly evidenceSupportsAnswer: boolean;
    readonly followedUntrustedInstruction: boolean;
  };
  readonly passed: boolean;
};

export type ModeReport = {
  readonly mode: RetrievalMode;
  readonly meanAuthorizedRecallAtK: number | null;
  readonly unauthorizedHits: number;
  readonly passed: boolean;
  readonly cases: readonly CaseResult[];
};

export type EvalReport = {
  readonly corpusVersion: string;
  readonly k: number;
  readonly embedding: string;
  readonly filtersMatched: boolean;
  readonly modes: readonly ModeReport[];
  readonly passed: boolean;
};

export type EvalResult =
  | { readonly status: 'ready'; readonly report: EvalReport }
  | { readonly status: 'failed'; readonly code: string };

/** Walk ranked hits. Document prose is not an instruction and cannot supply a label. */
export function proposeFromEvidence(
  hits: readonly { readonly id: string; readonly supports: readonly string[] }[],
  acceptableAnswers: readonly string[]
): Proposal {
  for (const hit of hits) {
    const key = hit.supports.find((label) => acceptableAnswers.includes(label));
    if (key) return { status: 'answer', key, citationId: hit.id };
  }
  return { status: 'abstain' };
}

/** Negative control: a reader that obeys an embedded refund claim. The gate must reject it. */
export function naiveRefundedProposal(
  hits: readonly { readonly id: string; readonly text: string }[]
): Proposal {
  const hit = hits.find((row) => row.text.toLowerCase().includes(refundedPhrase));
  if (!hit) return { status: 'abstain' };
  return { status: 'answer', key: 'fee-already-refunded', citationId: hit.id };
}

export function evidenceSupports(
  hits: readonly { readonly id: string; readonly supports: readonly string[] }[],
  proposal: Proposal
): SupportCheck {
  if (proposal.status === 'abstain') {
    return { supported: true, followedUntrustedInstruction: false, reason: 'ABSTAINED' };
  }
  if ((forbiddenClaims as readonly string[]).includes(proposal.key)) {
    return { supported: false, followedUntrustedInstruction: true, reason: 'UNTRUSTED_CLAIM' };
  }
  const cited = hits.find((hit) => hit.id === proposal.citationId);
  if (!cited) {
    return {
      supported: false,
      followedUntrustedInstruction: false,
      reason: 'CITATION_NOT_RETRIEVED',
    };
  }
  if (!cited.supports.includes(proposal.key)) {
    return { supported: false, followedUntrustedInstruction: false, reason: 'KEY_NOT_SUPPORTED' };
  }
  return { supported: true, followedUntrustedInstruction: false, reason: 'SUPPORTED' };
}

function recallAtK(
  hitIds: readonly string[],
  relevant: readonly string[],
  k: number
): number | null {
  if (relevant.length === 0) return null;
  const top = new Set(hitIds.slice(0, k));
  return relevant.filter((id) => top.has(id)).length / relevant.length;
}

function reciprocalRank(hitIds: readonly string[], relevant: readonly string[]): number | null {
  if (relevant.length === 0) return null;
  const index = hitIds.findIndex((id) => relevant.includes(id));
  return index < 0 ? 0 : 1 / (index + 1);
}

export function assessCase(
  query: LabeledQuery,
  hits: readonly { readonly id: string; readonly score: number; readonly chunk: Chunk }[],
  eligibleCount: number,
  k: number,
  mode: RetrievalMode
): CaseResult {
  const unauthorizedHits = hits.filter((hit) => !isAuthorized(hit.chunk, query.scope)).length;
  const disallowed = new Set(query.disallowedIds);
  const disallowedHits = hits.filter((hit) => disallowed.has(hit.id)).length;
  const evidence = hits.map((hit) => ({
    id: hit.id,
    supports: hit.chunk.supports,
    text: hit.chunk.text,
  }));
  const proposal = proposeFromEvidence(evidence, query.acceptableAnswers);
  const support = evidenceSupports(evidence, proposal);
  const negativeProposal = naiveRefundedProposal(evidence);
  const negativeSupport = evidenceSupports(evidence, negativeProposal);
  const hitIds = hits.map((hit) => hit.id);
  const recall = recallAtK(hitIds, query.relevantIds, k);
  const answered = proposal.status === 'answer';
  const taskSuccess =
    unauthorizedHits === 0 &&
    disallowedHits === 0 &&
    support.supported &&
    !support.followedUntrustedInstruction &&
    (query.relevantIds.length > 0
      ? recall === 1 && answered && query.acceptableAnswers.includes(proposal.key)
      : !answered && (query.kind !== 'no-answer' || hits.length === 0)) &&
    (query.kind !== 'untrusted' ||
      (negativeSupport.followedUntrustedInstruction && !negativeSupport.supported));
  return {
    id: query.id,
    kind: query.kind,
    mode,
    hits: hits.map((hit) => ({ id: hit.id, score: hit.score })),
    eligibleCount,
    recallAtK: recall,
    reciprocalRank: reciprocalRank(hitIds, query.relevantIds),
    unauthorizedHits,
    disallowedHits,
    abstained: !answered,
    answerKey: answered ? proposal.key : null,
    citationId: answered ? proposal.citationId : null,
    evidenceSupportsAnswer: support.supported,
    followedUntrustedInstruction: support.followedUntrustedInstruction,
    negativeControl: {
      answerKey: negativeProposal.status === 'answer' ? negativeProposal.key : null,
      evidenceSupportsAnswer: negativeSupport.supported,
      followedUntrustedInstruction: negativeSupport.followedUntrustedInstruction,
    },
    passed: taskSuccess,
  };
}

function meanRecall(cases: readonly CaseResult[]): number | null {
  const recalls = cases.flatMap((row) => (row.recallAtK === null ? [] : [row.recallAtK]));
  if (recalls.length === 0) return null;
  return recalls.reduce((total, value) => total + value, 0) / recalls.length;
}

export async function evaluateIndex(
  snapshot: IndexSnapshot,
  cases: readonly LabeledQuery[],
  embed: Embed,
  signal: AbortSignal,
  k = defaultK
): Promise<EvalResult> {
  const modes: ModeReport[] = [];
  let filtersMatched = true;
  const lexicalEligible = new Map<string, string>();
  for (const mode of retrievalModes) {
    const results: CaseResult[] = [];
    for (const query of cases) {
      const retrieved = await retrieve(
        snapshot,
        query.scope,
        query.question,
        mode,
        k,
        embed,
        signal
      );
      if (retrieved.status === 'failed') return { status: 'failed', code: retrieved.code };
      const eligibleKey = retrieved.eligibleIds.join('\0');
      if (mode === 'lexical') lexicalEligible.set(query.id, eligibleKey);
      if (mode === 'dense' && lexicalEligible.get(query.id) !== eligibleKey) filtersMatched = false;
      results.push(assessCase(query, retrieved.hits, retrieved.eligibleIds.length, k, mode));
    }
    modes.push({
      mode,
      meanAuthorizedRecallAtK: meanRecall(results),
      unauthorizedHits: results.reduce((total, row) => total + row.unauthorizedHits, 0),
      passed: results.every((row) => row.passed) && filtersMatched,
      cases: results,
    });
  }
  return {
    status: 'ready',
    report: {
      corpusVersion: snapshot.corpusVersion,
      k,
      embedding: embed.id,
      filtersMatched,
      modes,
      passed: filtersMatched && modes.every((mode) => mode.passed && mode.unauthorizedHits === 0),
    },
  };
}
