export type Store = 'east' | 'west';
export type Principal = { readonly store: Store; readonly role: 'frontline' | 'supervisor' };
// Trusted fixtures use validated-by-construction YYYY-MM-DD calendar dates.
export type Ticket = {
  readonly id: string;
  readonly store: Store;
  readonly orderDate: string;
  readonly promisedDate: string;
  readonly deliveryDate: string;
  readonly expedited: boolean;
  readonly expeditedFeeCents: number;
};
export const routes = ['standard-review', 'exception-review'] as const;
export type Route = (typeof routes)[number];

type Section = {
  readonly id: string;
  readonly text: string;
  readonly route?: Route;
};

export type Policy = {
  readonly id: string;
  readonly store: Store;
  readonly visibility: 'standard' | 'supervisors';
  readonly title: string;
  readonly effectiveFrom: string;
  readonly effectiveUntil?: string;
  readonly sections: readonly Section[];
};

export type Evidence = Section & {
  readonly title: string;
  readonly effectiveFrom: string;
};

export type Embed = (
  texts: readonly string[],
  signal: AbortSignal
) => Promise<readonly (readonly number[])[]>;

const stopWords = new Set(
  'a an and are can did do for i is my of or should the to we what'.split(' ')
);
const words = (text: string) =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => !stopWords.has(word));

function lexicalScores(query: string, sections: readonly Evidence[]): number[] {
  const terms = [...new Set(words(query))];
  const tokens = sections.map((section) => words(section.text));
  // Weighted overlap: a match on a rare word counts more than a match on a common one.
  const weights = terms.map((term) =>
    Math.log1p(tokens.length / (1 + tokens.filter((row) => row.includes(term)).length))
  );
  return tokens.map((row) =>
    terms.filter((term) => row.includes(term)).length < 2
      ? 0
      : terms.reduce((total, term, index) => total + (row.includes(term) ? weights[index] : 0), 0)
  );
}

function cosineScores(vectors: readonly (readonly number[])[], sectionCount: number): number[] {
  const dimension = vectors[0]?.length;
  if (
    !dimension ||
    dimension > 4096 ||
    vectors.length !== sectionCount + 1 ||
    vectors.some(
      (v) => !Array.isArray(v) || v.length !== dimension || v.some((n) => !Number.isFinite(n))
    )
  ) {
    throw new Error('Unexpected embedding shape.');
  }
  const units = vectors.map((vector) => {
    const norm = Math.hypot(...vector);
    if (!Number.isFinite(norm) || norm === 0) throw new Error('Invalid embedding norm.');
    return vector.map((value) => value / norm);
  });
  const [query, ...sections] = units;
  return sections.map((section) => query.reduce((sum, value, i) => sum + value * section[i], 0));
}

export async function retrieve(
  policies: readonly Policy[],
  principal: Principal,
  ticket: Ticket,
  question: string,
  signal: AbortSignal,
  embed?: Embed
): Promise<Evidence[]> {
  signal.throwIfAborted();
  if (ticket.store !== principal.store) return [];

  // Authorize and apply policy versions before ranking, embedding, or assembling any prompt.
  const eligible = policies
    .filter(
      (policy) =>
        policy.store === principal.store &&
        (policy.visibility === 'standard' || principal.role === 'supervisor') &&
        policy.effectiveFrom <= ticket.orderDate &&
        (policy.effectiveUntil === undefined || ticket.orderDate < policy.effectiveUntil)
    )
    .flatMap((policy) =>
      policy.sections.map((section) => ({
        ...section,
        id: `${policy.id}#${section.id}`,
        title: policy.title,
        effectiveFrom: policy.effectiveFrom,
      }))
    );

  if (eligible.length === 0) return [];
  const scores = embed
    ? cosineScores(
        await embed([question, ...eligible.map((section) => section.text)], signal),
        eligible.length
      )
    : lexicalScores(question, eligible);
  signal.throwIfAborted();
  return eligible
    .map((section, i) => ({ section, score: scores[i] }))
    .filter(({ score }) => (embed ? score >= 0.3 : score > 0))
    .sort((a, b) => b.score - a.score || a.section.id.localeCompare(b.section.id))
    .slice(0, 3)
    .map(({ section }) => section);
}
