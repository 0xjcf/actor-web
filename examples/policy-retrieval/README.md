# Support policy retrieval and business gates

A support rep asks whether a customer can get their expedited shipping fee back
after an order missed its promised delivery date. The assistant recommends where
to send the request and cites the applicable policy. It cannot approve or issue
a refund.

## Run the demo

From the workspace root, after `pnpm install` and `pnpm build`:

```sh
pnpm examples:policy-retrieval
pnpm examples:policy-retrieval --simulate-approval
pnpm examples:policy-retrieval --summary
pnpm examples:policy-retrieval --no-trace
```

The offline command needs no credentials or network. It streams the full
terminal trace to stderr and emits one JSON report per case on stdout. The first
two cases use the **same caller, question, order date, route, and citation**.
The scripted model intentionally proposes a standard review in both cases. Only
the verified delivery date changes:

| Ticket and caller | Expected scripted result | Model calls |
| --- | --- | ---: |
| `E-104`, East frontline | Eligible for standard fee review; refund approval is pending | 1 |
| `E-106`, East frontline | Not eligible: the same citation passed, but delivery was on time | 1 |
| `E-104`, East operations supervisor | Eligible for exception review; refund approval is pending | 1 |
| `E-104`, West operations supervisor | Ticket unavailable, identical to a missing ticket | 0 |

Both frontline proposals cite `east-delivery-v2#fee-review`. The on-time
case is an expected denial, not a demo failure, and emits no recommendation.
The out-of-store case never starts an agent session.

The trace shows the scoped assignment, candidate, and structured
`output.validated` checks. In the on-time case,
`citation.supports-route` passes but `policy.missed-delivery-promise` fails with
`DELIVERED_ON_TIME`. With no output flags, the live and local generation
commands display the full trace and a formatted
**Policy review results** section. The section shows each case's eligibility,
approval, available policy and delivery details, and call counts.

In any mode, use `--summary` for the formatted report without traces, or
`--json` (also `--no-trace`) for JSON Lines without traces. Add `--trace` to
`--summary` or `--json` to see the full trace alongside that output.

### Separate approval step

Without `--simulate-approval`, an eligible review is **pending — refund not
approved**. With the flag, the CLI submits one synthetic human decision for the
frontline `E-104` case. The store-scoped `refund-approver` approves only the
verified **$14.99 expedited shipping fee**. The supervisor case is a separate
walkthrough and stays pending. No second model call is made for approval.

The [approval step](approval.ts) binds the decision to the host-created review
ID, ticket, cited policy, and charged fee. A frontline rep, a support
supervisor, or an approver from a different store cannot record the decision.
An authorized approver may approve or decline a pending review, but cannot
overwrite a final decision. `--json` reports this state separately from the
assistant's recommendation. The demo simulates verified identities and keeps
decisions in memory; it has no login, durable approval store, or refund tool.

### Opt-in providers

<!-- Generation and retrieval switches in demo.ts; commands from package.json and ../../package.json. -->

- `pnpm examples:policy-retrieval:live` uses `OPENAI_API_KEY` and
  `OPENAI_ANALYST_MODEL` from the workspace `.env.local`, like the retail example.
  It defaults to `gpt-4.1-mini` via Chat Completions. Codex model IDs select
  Responses automatically; append `--responses` to select it explicitly.
  This sends eligible synthetic evidence to OpenAI and can incur charges.
  Live mode omits the intentionally wrong scripted control; use the offline
  demo to reproduce the matched pass and block.
- `pnpm examples:policy-retrieval:local` uses an already running loopback
  OpenAI-compatible server. Export `ACTOR_WEB_LOCAL_BASE_URL` (for example,
  `http://127.0.0.1:8000/v1`) and `ACTOR_WEB_LOCAL_MODEL`. Local generation uses
  Chat Completions, sends no cloud key, and permits neither redirects nor
  provider fallback. `--local` cannot be combined with `--live` or hosted
  Responses options. Like hosted generation, it omits the scripted control.
- For local semantic search, start an OpenAI-compatible embedding server, set
  `POLICY_EMBEDDING_URL` (e.g. `http://127.0.0.1:8000/v1/embeddings`) and
  `POLICY_EMBEDDING_MODEL` in the shell, then run
  `pnpm examples:policy-retrieval --embeddings`. Generation remains scripted.
  The adapter only accepts loopback URLs and sends no API key. Both the `:live`
  and `:local` commands also accept `--embeddings`; generation and embedding
  settings are independent.

## What the example enforces

1. The host supplies the caller's role and store separately from the request.
   It looks up the ticket within that store and ignores identity or delivery
   claims in the question. These fixture identities simulate verified claims;
   the example does not authenticate callers.
2. [Retrieval](retrieval.ts) filters whole documents by store, audience, and the
   trusted order date **before** ranking or embedding any sections. Each
   version covers `[effectiveFrom, effectiveUntil)`; the June order uses the May
   revision even though the July revision is newer. Archived versions can still
   apply to older orders. Up to three matching sections reach the model; when
   none qualify, generation is skipped. The toy relevance cutoffs are not
   calibrated production thresholds.
3. The [Actor-Web specialist](assistant.ts) has one model turn and no tools.
   The **evidence checks** reject a proposal if the citation was not retrieved
   or does not support the proposed route. The separate **business checks**
   block a supported proposal if verified shipping was not expedited or
   delivery did not miss the promise. A blocked result has a reason but no
   guidance. Only an eligible proposal is rendered as a recommendation.

A valid citation establishes evidence for a review route, not general semantic
correctness, refund eligibility, or approval authority. Reading the internal
procedure does not grant write access. Treat raw traces and embedding inputs as
sensitive in a production integration; this demo uses synthetic data throughout.

Run `pnpm test:examples` for regressions covering the actual model and embedding
requests, effective dates, cross-store denial, no-match abstention, rejected
citations, and valid proposals blocked by trusted ticket facts.
