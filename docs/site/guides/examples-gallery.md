---
title: Examples gallery
description: Learn Actor-Web from one actor and one model call to evaluated agents, multi-process workflows, and recovery.
---

# Examples gallery

Start with one message and one model call. Then add tools, host-owned gates,
comparative evals, and finally deployment and recovery. The examples are ordered
by the concepts they introduce, not by how much code they contain.

For a first application, start with the [five imports for a topology app](/api/#primary-application-imports).
Ping/Pong below illustrates the embedded path instead. For a first agent, use
[`agent.run()`](/guides/hosted-agent); the interactive demos use `agent.start()`
so you can inspect the model's candidate before validation.

From a repository checkout, run `pnpm install` and `pnpm build` once. Run the
commands below from the workspace root. To open the interactive gallery, run
`pnpm examples` and open the URL printed in the terminal (default:
[127.0.0.1:4173](http://127.0.0.1:4173/)).
Start with the scripted or local modes below; optional live model commands in
the linked READMEs may require credentials and incur charges.

## Foundations

### 1. Ping/Pong

Select **Ping/Pong** in the gallery, then choose **Play exchange** to watch one
message at a time. Use **Pause** and **Next message** to inspect each handoff, or
choose **Next message** from the start to step through at your own pace.

Follow the two `ask()` calls: Host asks Ping with `{ type: 'START' }` and gets
`{ type: 'PING' }`, then passes that same reply object to Pong and gets the
string `'PONG'`. The trace shows the message objects passed to each call and
both handler replies. There is no `send()` call: `send()` does not wait for a
reply. The animation replays messages recorded by a real browser-local actor
system; the slow pace does not reflect runtime latency.
Expect **Run #1 complete · 4 messages** after the final reply. **Run again**
starts a fresh exchange and increments the run number. **Reset** clears the
trace and returns to Ready without starting the actors. No topology, model,
or tools are involved.

![Completed Ping/Pong run with a PONG reply at Host and all four messages in the trace](./ping-pong-exchange.png)

Read the [two-actor walkthrough](https://github.com/0xjcf/actor-web/blob/HEAD/docs/examples/agent-app-north-star.md#pingpong-behaviors-only)
for the code, or [Your first actor](/getting-started/your-first-actor) for an
introduction to handlers.

### 2. Retail Analyst

Select **Retail Analyst** in the gallery or follow **Next** from Ping/Pong.
Choose **Run analysis** to see the host calculate the largest day-over-day
increase for fixture product `P005`: 114 to 342 units (+200%) on January 12,
2024. The timeline animates the observed stages, not the execution. It selects
each new stage automatically until you click a stage to inspect it.

- **Prepare facts:** the application reads the fixtures and does the arithmetic.
- **Request advice:** `createAgent({ spec, provider, … })` and `agent.start()`
  run one bounded Actor-Web session. Expand **Inspect the actual model input**
  to see the system instructions and the evidence passed to the provider.
- **Receive candidate:** inspect the upstream HTTP status in live mode, when
  the provider sent one. A successful response is not approval.
- **Validate output:** `handle.validateOutput()` checks the reply's shape and
  citations. **Reveal advice** turns blue only after this check passes;
  it still does not prove why sales increased.

**Scripted (offline)** is the default. To make one real local inference call,
start your loopback OpenAI-compatible server, set `ACTOR_WEB_LOCAL_BASE_URL`
and `ACTOR_WEB_LOCAL_MODEL` for `pnpm examples`, then select **Live local
model**. If the provider requires a key (for example, authenticated oMLX), set
`ACTOR_WEB_LOCAL_API_KEY` in the repository root's `.env.local` and restart
`pnpm examples`. The gallery server sends the key only to the loopback
provider; the browser never receives it. This mode never falls back to a
cloud or scripted response. Facts remain visible if the provider fails or the
candidate is rejected. Static builds support scripted mode only.

![Completed scripted run with the Request advice API inspector, host calculation, and blue Reveal advice button](./retail-analyst-result.png)

The terminal equivalents are `pnpm examples:analyst` and `pnpm examples:analyst:local`.
The [analyst README](https://github.com/0xjcf/actor-web/blob/HEAD/examples/retail-analyst/README.md)
also compares this single-call design with a tool-directed baseline.

## Bounded agent workflows

### 3. Portable Specialist

Select **Portable Specialist** in the gallery or follow **Next** from Retail
Analyst. Choose **Read, then cite** and run the review. Select a recorded stage
to inspect `createAgent()` and `agent.start()`, the proposed call, the handler's
return, and the actual tool message sent back to the provider. Expect two
provider calls, one tool dispatch, and an accepted citation.

Try **Unassigned path** and **Ungranted tool** to see two different refusals
before dispatch. Then try **Quote without reading**: the exact same quote
passes the schema, but `handle.validateOutput()` rejects it because no read in
this run returned it. The assigned inventory is not evidence of a read.

![Portable Specialist showing three passed validation checks, one tool dispatch, and the accepted source citation](./portable-specialist-review.png)

The browser lesson is scripted and uses only in-memory fixture data. The
terminal equivalent of the happy path is
`pnpm --filter @actor-web/example-portable-specialist demo`. See the
[specialist README](https://github.com/0xjcf/actor-web/blob/HEAD/examples/portable-specialist/README.md)
for the expected results of each case.

### 4. Gated Chain

Run `pnpm examples:gated-chain`. Compare first-pass success, a successful repair,
and a repair that fails the same gate. Look for the `:repair` run after the
failed check and `EXPLAIN SKIPPED` when Extract still cannot pass. The
[chain guide](https://github.com/0xjcf/actor-web/blob/HEAD/packages/actor-agent/README.md#gate-a-prompt-chain)
explains why preserving a verbatim quote does not validate the explanation.

### 5. Support Policy Retrieval

Run `pnpm examples:policy-retrieval --summary --trace`. Compare the late and
on-time tickets: the same citation supports the proposed route, but only the
late delivery is eligible for review. Notice that a cross-store caller gets no
ticket details and makes no model calls. The
[policy README](https://github.com/0xjcf/actor-web/blob/HEAD/examples/policy-retrieval/README.md)
shows the separate human-approval simulation; it does not issue a refund.

## Evaluation and local inference

### 6. Retail Investigation

Run `pnpm examples:investigation:evaluate`. Compare fixed, rule-directed, and
adaptive strategies by reads, model calls, and fixture checks. The held-out
replay (`pnpm examples:investigation:replay`) scores a versioned capture without
inference. A scripted pass or that replay verifies scoring and wiring, not model
quality or the accuracy of free-form explanations. The
[recorded experiments](https://github.com/0xjcf/actor-web/blob/HEAD/examples/retail-investigation/README.md)
include the earlier live comparisons.

### 7. Policy Retrieval Lab

Run `pnpm examples:policy-retrieval-lab`. Compare lexical and deterministic dense
retrieval on one versioned corpus. The offline gate reports authorized recall@k
and requires zero unauthorized hits on denial cases. Stale revisions, no-answer
queries, and instructions embedded in documents must not become the answer.
Optional loopback embeddings stay off the default path. This is a filter and
evidence-support check, not a neural retrieval benchmark or a refund approval.

### 8. Mesh Pong

Start `pnpm examples:dev:local` and open [Mesh Pong](http://127.0.0.1:4173/mesh-pong/ui/).
Compare human and deterministic reflex play before trying the optional local
model. The [Mesh Pong README](https://github.com/0xjcf/actor-web/blob/HEAD/examples/mesh-pong/README.md)
shows how to observe stale planner results, fallback, and contention. This is a
latency and authority exercise, not a model accuracy benchmark.

## Integration, deployment, and recovery

### 9. Ignite Headless Host

Run `pnpm examples:logistics`. Follow a shipment from REST ingress to the
actor-owned lifecycle and browser projection. The
[Logistics walkthrough](https://github.com/0xjcf/actor-web/blob/HEAD/docs/examples/ignite-element-host.md)
separates the server, routing worker, and UI. For the model prompt and tool
definitions only, run `pnpm examples:logistics:prompt`; it makes no model call.

### 10. Parallel SDLC Teams

Start here for the SDLC walkthrough. Open the
[team dashboard](http://127.0.0.1:4173/parallel-sdlc-teams/) for the offline
workflow or [configure a loopback model](https://github.com/0xjcf/actor-web/blob/HEAD/README.md#storefront-release-review)
and select **Storefront release review**. Only Review calls the model. The
[first Inkling run](https://github.com/0xjcf/actor-web/blob/HEAD/examples/parallel-sdlc-teams/evals/20261201T195130554Z-storefront-inkling.json)
held Checkout: the retry receipt did not identify the submission. After the fixture
recorded both request and submission IDs, the
[second Inkling run](https://github.com/0xjcf/actor-web/blob/HEAD/examples/parallel-sdlc-teams/evals/20261201T195718578Z-storefront-inkling.json)
documented both tickets with full evidence. Broken Checkout stopped at Test and
made no review call. With only double-click evidence, Inkling incorrectly approved
Checkout, as in the [earlier Qwen run](https://github.com/0xjcf/actor-web/blob/HEAD/examples/parallel-sdlc-teams/evals/20261201T191049055Z-storefront-live.json).
The host rejected that approval and skipped the release note. The guard worked;
the reviewer did not pass the insufficient-evidence case.

For a scripted failure, run `pnpm examples:parallel-teams --fail-checkout`.
One lane stops at its failed check while the other finishes. Then follow the
[loopback recovery walkthrough](https://github.com/0xjcf/actor-web/blob/HEAD/docs/examples/agent-app-north-star.md#sprint-2-lose-a-process-not-the-task-identity)
with `pnpm examples:parallel-teams:loopback`. A missing receipt stays unknown;
recovery looks up the original attempt. This is a scripted, single-machine
proof, not a production deployment.

### 11. Support approval capstone

Run `pnpm examples:support-capstone:faults`. An authenticated fixture opens a
store-scoped policy review, a separate approver records a durable decision, and
a host-owned adapter simulates one refund write. Compare restart after approval,
a lost receipt, a repeated request, a denied approval, and provider degradation.
A timeout reconciles the original attempt; it does not assume failure or issue
another write. Traces are metadata only. This is not a payment integration and
does not claim exactly-once execution.

For real deployment responsibilities beyond these demos, see
[Production operations](/operations/production).

## Companion application

The separate [agent-starter Board Ignite workspace fixture](https://github.com/0xjcf/actor-web/blob/HEAD/docs/examples/agent-app-north-star.md#3-agent-starter-board-ignite-workspace-fixture)
shows team-owned queue projections and scripted delivery receipts. It is not
a live ticket or specialist runner.

## Archived integration reference

The original [Actor Workflow Dashboard](http://127.0.0.1:4173/fas-agent-loop/)
still runs in the examples server. The
[integration notes](https://github.com/0xjcf/actor-web/blob/HEAD/examples/fas-agent-loop/README.md)
compare coordinator-led and artifact-driven workflows. This is a
deterministic fixture, not the current SDLC walkthrough or operator console.
