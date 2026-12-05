# The check passed. Why is the dashboard still waiting?

Behind the scenes of Actor-Web · Runtime 0.5 and Agent 0.4 release preview · About 9 minutes on camera

> This preview records the earlier candidate. For the current checkout's
> package boundary and removed aliases, see
> [Migrating existing imports](../site/api/index.md#migrating-existing-imports).

## Cold open: the missing receipt

Watch the Checkout lane. Its worker has run a check, the candidate passed, and the worker has written down the result. Now we deliberately withhold the message that carries that result back. The Profile team goes all the way through Review and finishes its documentation. Checkout sits there saying **unknown**.

If you were building this dashboard, what would you put on that button? “Retry check” is tempting. It’s also wrong: we just watched the check run. In our demo the button says **Look up and deliver**. It asks for the receipt that already exists. Checkout goes to Review. Deliver the same receipt a second time and nothing new starts. Final score: one check, one Review.

That little button explains a lot of the work in this Actor-Web release candidate. We changed how developers talk to actors, how agents hand work back, and how a workflow recovers when the only honest answer is “I don’t know yet.” Let’s start with the line of code behind the screen.

## One way to talk to an actor

Suppose I’m writing an interactive dashboard. Here’s the entire Ignite source configuration I want to show on screen:

```ts
source: runtime.actors.dashboard.source,
```

No parentheses. Ignite calls the factory with the host context when it needs a source. If the dashboard only displays progress, the last word becomes `readModel`. That version can observe snapshots and events, but it doesn’t get `send` or `ask`. And if I’m ordinary application code sending a message, I don’t need a UI source at all: I call `send` or `ask` on `runtime.actors.dashboard`.

Why not call the interactive source `commands`? We found a real trap there. Locally, the command source can also see state. At a gateway, it deliberately skips the projection stream. A component could look fine on a laptop and stop updating when connected to a server. Using `source` for a component that both watches and acts says what we need in either place. A gateway still needs its connection options.

The convention holds beyond dashboards. A fixed actor has a handle under `runtime.actors`; an actor family selects its member with `.instance(params)`. The older access paths still work, but our examples and architecture check now point application authors down the same path. Even an actor named `stop` no longer collides with the runtime’s own `stop()`.

We also took a guess out of request/reply. Previously a caller could write `ask<MyReply>(message)` and make a convincing claim about an answer it didn’t own. Now the protocol declares the reply with `ActorRequest`, or the behavior infers it from the `.on({ ... })` handler for that command. A `PING` handler that returns the literal `PONG` gives the caller that type. An untyped protocol gives it `unknown`. No extra field crosses the wire, and TypeScript still doesn’t validate a remote payload for you.

## A quote that passes JSON validation and still fails the assignment

Here’s my favorite agent demo in this batch. Extract gets a document and has to return one verbatim quote. Explain gets to interpret it. Imagine Extract quietly changes one word. The document ID is good. The revision is good. The JSON is immaculate. Do we really want to spend another model call explaining a quote nobody wrote?

The hosted runner now lets us ask the right question with `handle.validateOutput()`. It uses the spec and the original assignment, not whatever the model remembers being asked. The failed check can name `quote.verbatim-in-source` even with tracing off. Our example gives the *whole chain* one repair attempt in a fresh session. If the quote still doesn’t match, Explain never starts. If it does match, we’ve established something narrow and useful: those words occur in that revision. We haven’t established that the explanation is true.

Underneath that demo, a portable spec describes one specialist’s purpose, prompt, tools and output. The in-process runner opens a fresh actor session for the assignment. The host supplies the provider, explicit grants, actual `toolHandlers`, and budgets for turns, tool attempts, bytes and time. A model asking for a tool doesn’t grant it. A Planner allowed to read one assigned file doesn’t thereby get a filesystem browser.

Most callers can use `agent.run({ ...task, signal })` for the validated result. Use `agent.start(task, { signal })` when you need to distinguish raw output, validation, and whether local work has actually settled. Evidence is optional. Requesting cancellation isn’t proof that a remote provider stopped working. And if the host needs to inspect a tool result before paying for another turn, it can defer continuation rather than automatically calling the model again.

## The experiment where we gave the model less to do

In the Retail Analyst fixture, sales go from 114 units to 342. We used to let the model direct the reads and ask a tool for the calculation. In the new version, the application reads the sales, computes the 200% increase, and fetches weather for the right date. Then it gives the model one job: propose an explanation consistent with that evidence.

In three recorded live pairs, average model calls went from four to one. Both versions got the arithmetic right. The part worth reading in the evaluation is what **didn’t** improve: a model could still describe a temperature as “relatively low” without having a comparison temperature. A valid citation tells us where to look. It doesn’t turn an adjective into a measured fact.

That’s why we kept the traces and the losing experiments. The runner can emit bounded, per-run events as terminal output or JSONL; you can select metadata, capture evaluation content, or switch tracing off. In the companion Retail Investigation, we compare fixed, rule-directed, adaptive and hybrid reads. A held-out replay scores captured decisions without calling a model again. You can inspect a rejection alongside a success instead of quietly dropping the expensive attempt that failed.

## Back to Checkout: what survives a restart?

The first missing-receipt demo runs in memory. The follow-up uses three Node processes on one machine: a control process and two authenticated workers. This time we can kill a process. If the worker recorded the receipt, recovery can look it up. If control already accepted it but hadn’t handed the work to Review, recovery can deliver that pending handoff. A receipt from the other worker doesn’t count, even if its contents look right.

Now kill the worker a little earlier: after it recorded execution, before it stored the receipt. The execution count says one; the Review count says zero. Checkout stays unknown while Profile finishes. Reconnecting the read-only dashboard changes neither count. This is a recovery test with local journals, not a claim of exactly-once execution or a demo of cloud VM isolation.

We carried that lesson into a support example with higher stakes. A retrieved policy may justify *opening* a refund review. A separate approver records the decision. Only the host can submit the simulated refund. If the response times out after the write, the host looks up the original attempt instead of issuing a second refund. The companion retrieval lab checks store, role and effective date before ranking policy text. Getting a convincing passage from the wrong store is a failed result, not a good answer.

## Before we call it a release

A few less visible fixes make those stories hold up. Nested browser asks now belong to the calling actor’s open turn; an unrelated turn can’t borrow it. An expired local ask clears its fallback timer instead of keeping Node alive. Duplicate submissions to the workflow dashboard share one run, and a conflicting reuse of the same task ID is refused. Mesh Pong’s timeout tests now advance a clock instead of hoping the scheduler races the right way.

We’ve run the stable release rehearsal: tests, package builds, and tarball previews. Nothing has been published. If you try just one thing from this checkout, open the held-receipt dashboard. Before you click **Look up and deliver**, ask what a fresh reader could actually know. Then click twice and watch the Review count. That’s the behavior I’d want to keep even if we renamed every API tomorrow.

---

## Show notes — not part of the narration

This is one **combined candidate**, including the release prepared on `main` but never published. The “Prepared on `main`” versions are repository milestones, not npm upgrade steps.

| Package | Published on npm | Prepared on `main` | Combined candidate |
| --- | --- | --- | --- |
| `@actor-web/runtime`, `@actor-web/testing` | 0.3.0 | 0.4.0 | 0.5.0 |
| `@actor-web/agent` | 0.2.2 | 0.3.0 | 0.4.0 |
| `@actor-web/lattice` | 0.2.2 | 0.2.3 | 0.2.4 |
| `@actor-web/cli`, `@actor-web/labs-mesh` | 0.1.1 | 0.1.2 | 0.1.3 |

### Import guidance for this preview (historical)

- **Runtime:** Prefer `defineTopology`, `startNode`, `serveHttp`, `createClient`, `createReadModelClient`, and the `createGateway…Source` factories. Their older names remain aliases. The identity helper `createActor` is deprecated: pass the behavior directly and spawn it when you want a running actor. For typed asks, remove the caller’s reply type argument and declare the reply on the protocol or handler. Typed addresses and command-capable sources carry that contract too.
- **Definitions:** `@actor-web/runtime/definition` checks flat XState v5 JSON against size, depth, state and transition limits and an action/guard manifest. It doesn’t execute the machine or authorize effects. The neutral `@actor-web/runtime/source` entry was **already** in published 0.3.0.
- **Hosted agents:** `spec.tools` declares tools; `grants` authorizes them; `toolHandlers` supplies implementations. A promise returned where a synchronous tool authorization decision is required is refused before dispatch. `@actor-web/agent/portable` supports custom runners; `/runner` hosts locally, `/zod` adds task-aware structured validation, and `/terminal` formats trace events. Preview users: `createActorRuntime` became `createAgentRunner`, `AgentDefinition` became `AgentSpec`, and `DEFINITION_MISMATCH` became `SPEC_MISMATCH`.
- **Model integration:** Replace `createOpenAiCompatibleLlmProvider` and its options type with `createLlmProvider` and `LlmProviderOptions`. Chat Completions remains supported; a `/responses` endpoint selects the Responses protocol, with optional reasoning summaries on compatible models. Tool examples are opt-in descriptions, not executions. Prefer `LLM_TOOL_NAME`, `ModelToolDefinition`, and `createLlmToolRegistry`; the previous names for these three remain available. Reused loop actors can explicitly reset history, and checkpoints retain a deferred turn.
- **Companion packages and tooling:** Testing follows Runtime in lockstep. Lattice and the CLI host use the canonical runtime APIs internally; the CLI commands and Labs Mesh API are unchanged. Packaging checks cover ESM/CommonJS consumers and distinguish dependency-only CLI bumps from direct changes. The examples gallery now leads from Ping/Pong to evaluated agents and recovery; the retired FAS tracker is not a runtime dependency.

### Watch it happen

From the checkout, install dependencies and run `pnpm build` first. These demos use scripted or local fixtures unless you explicitly select a live mode.

- [Two teams, one withheld receipt](../examples/agent-app-north-star.md): `pnpm examples:dev:local`, then open **Parallel SDLC Teams → held-receipt dashboard**. The same walkthrough covers the three-process loopback run.
- [The quote gate](../../examples/portable-specialist/gated-chain.ts): `pnpm examples:gated-chain`. Watch for `EXPLAIN SKIPPED` after a failed repair.
- [The recorded retail comparison](../../examples/retail-analyst/README.md) and [the held-out investigation](../../examples/retail-investigation/README.md): `pnpm examples:analyst` and `pnpm examples:investigation:replay`.
- [Policy retrieval lab](../../examples/policy-retrieval-lab/README.md) and [refund fault walkthrough](../../examples/support-capstone/README.md): `pnpm examples:policy-retrieval-lab` and `pnpm examples:support-capstone:faults`.
- [Full examples gallery](../site/guides/examples-gallery.md), [Ignite integration](../site/guides/ignite-element.md), and [specialist execution contract](../specialist-execution-contract.md).
