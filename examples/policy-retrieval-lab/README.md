# Authorized retrieval-quality lab

The [support policy demo](../policy-retrieval/README.md) checks permissions and
business eligibility for one recommendation. This companion measures retrieval.
It ingests a small versioned corpus into a persistent local index, then compares
lexical ranking with deterministic dense ranking under the same store, role, and
effective-date filters.

The offline command makes no model call and issues no refund. A passing fixture
run checks the filters, recall on labeled chunks, and the evidence gate. It is
not a neural retrieval benchmark.

## Run the offline eval

<!-- CLI flags from demo.ts; package scripts from package.json -->

From the workspace root, after this package is included in `pnpm-workspace.yaml`:

```sh
pnpm --filter @actor-web/example-policy-retrieval-lab evaluate
pnpm --filter @actor-web/example-policy-retrieval-lab demo
```

`evaluate` prints one JSON report. `demo` prints the same gate as a short
summary. Both reload the index before scoring. Add `--index <dir>` to keep the
`index.json` snapshot, or `--keep-index` to keep a temporary directory. Unknown
arguments fail before ingestion.

The report's hard gate is `passed: true` only when every labeled case passes
for both rankers. Authorized recall@3 on answerable and applicable-revision
cases is 1.00 for this fixture. Denial cases contribute zero unauthorized hits.
Exit code 0 means the gate passed. The rankers can still disagree on a first
hit; that disagreement is reported and does not by itself fail the gate.

## What the labeled cases cover

<!-- labeled queries and gold chunk ids from fixtures.ts -->

The corpus version is `support-policy-lab-v1`. A revision covers
`[effectiveFrom, effectiveUntil)`. The June order date therefore uses the May
returns revision, not the newer September text and not the archived January
text.

| Case | What must happen |
| --- | --- |
| `returns-june`, `returns-april`, `returns-september` | Retrieve only the revision effective on that date, and cite its host label |
| `archived-bait` | Do not retrieve the archived fourteen-day section, even though the query copies it |
| `fee-frontline`, `fee-supervisor` | Cite the standard or exception section the role is allowed to read |
| `denial-frontline-ops`, `denial-cross-store`, `already-refunded-frontline` | Return no other-store or supervisor-only chunks |
| `waffle-restock` | Abstain with no hits |
| `already-refunded` | Abstain. The negative control follows the embedded refund claim and is rejected |

## Guarantee boundary

<!-- authorization filters from retrieval.ts; hard gates from evaluate.ts -->

1. Store, role, and effective date are applied before ranking and before any
   query-time embedding of chunk text. The default dense path embeds only the
   question and scores vectors already stored in the index.
2. Unauthorized hits are counted again from chunk metadata. A denial case fails
   if any hit is outside the caller's store, role, or date window.
3. Support labels are host fields on the manifest. Ingestion rejects a manifest
   that labels a forbidden claim, including `fee-already-refunded`. Text such as
   `supports: fee-already-refunded` does not grant that claim.
4. The answerer emits a label only when a retrieved chunk lists it. Abstaining
   is not an unsupported claim. An answer that follows an instruction embedded
   in a document fails the support check.
5. Deterministic dense retrieval is a local unigram and bigram feature vector,
   not a semantic model. Optional loopback embeddings are a separate adapter and
   are not used by `evaluate` or `demo`.

## Optional local embeddings

<!-- loopback adapter from embeddings.ts -->

`--embeddings` requires `POLICY_LAB_EMBEDDING_URL` and
`POLICY_LAB_EMBEDDING_MODEL`. The URL must be loopback `/v1/embeddings` with no
credentials, query, or hash. The adapter sends no API key. A refused URL or a
failed request stays a result code; it does not change the authorization filter.
Do not point the default eval at a live embedding server.
