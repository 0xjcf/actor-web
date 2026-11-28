---
title: API Reference
description: The primary actor runtime, agent runner, and testing entry points.
---

# API Reference

Actor-Web ships as a small set of packages and subpath entry points. Import from
the narrowest one that fits — browser code should not pull in Node entry points.

## Entry points

| Import | Use for |
| --- | --- |
| `@actor-web/runtime` | Core: [`defineBehavior`](/api/define-behavior), messages, runtime client. |
| `@actor-web/runtime/topology` | [`defineTopology`](/api/topology) and the `actor`/`node`/`supervisor`/`tool` DSL. |
| `@actor-web/runtime/browser` | Browser-safe sources & clients (no Node built-ins). |
| `@actor-web/runtime/node` | [`serveNode`](/api/runtimes), HTTP ingress — server only. |
| `@actor-web/agent` | `createAgentLoopBehavior` and provider-facing tools (`ModelToolDefinition`, `createLlmToolRegistry`). |
| `@actor-web/agent/portable` | `AgentSpec` and `createAgent(runner, spec)` for binding to a custom `AgentRunner`. |
| `@actor-web/agent/runner` | Start here for typed assignments: `createAgent({ spec, ...options })` and `agent.start(context).result`. |
| `@actor-web/agent/zod` | Optional `structured` and `defineTool` helpers for output and tool contracts. |
| `@actor-web/agent/terminal` | `createTerminalTraceReporter` for opt-in human-readable `trace.onEvent` output; `formatTerminalTraceEvent` to format a single event without writing. |
| `@actor-web/testing` | [State-machine analysis](/api/testing) test helpers. |

The agent subpaths above are present in this checkout, not in `@actor-web/agent@0.2.2`.

### Migrating existing imports

In this checkout the `ActorWeb`-named exports are deprecated aliases. Update
the imported names on the **same entry point**; no runtime or wire migration
is needed. For example, use `defineTopology` instead of `defineActorWebTopology`,
`startNode` instead of `startActorWebNode`, and `LLM_TOOL_NAME` instead of
`ACTOR_WEB_LLM_TOOL_NAME` (the tool is still named `"llm"`).

For a gateway-backed projection, use `createGatewayReadModelSource`; for a
command-capable gateway source use `createGatewayCommandSource`. The ref-backed
`createActorReadModelSource` and `createActorCommandSource` have not changed.
`ActorMessageOf<T>` extracts the message from an actor descriptor; `ActorMessage`
is the base envelope, not a replacement for the extractor.

## Actor runtime or agent runner?

```ts
import { createAgent } from '@actor-web/agent/runner';

// Host the actors that own shipment state and process lifecycle messages.
const runtime = await startRuntime(shipmentTopology);

// Ask a specialist to investigate one shipment; it does not own that lifecycle.
const inquiry = createAgent({ ...options, spec: inquirySpec });
const answer = await inquiry.start({ tracking_id: shipmentId, signal }).result;
```

An `AgentSpec` describes the purpose, system prompt, requested tools, and output
parser. The host supplies the provider, tool grants and implementations, and
execution limits. The runner factory binds the spec once for both trusted
execution and typed output parsing. Construction starts no actor; each admitted
`start` opens a fresh session. Keep the handle for `readTrace()` and
`waitForSettlement(timeoutMs)`. Pass `{ assignmentId, revision }` to `start` as
a second argument to record evidence, including the spec parser's verdict.

**Extension boundary.** For a custom execution backend, use `createAgent(runner, spec)` from
`@actor-web/agent/portable`. Its `start(context)` guarantees only a typed
`result` promise. Preview callers should replace `await agent.run(context)` with
`await agent.start(context).result`; `AgentRunner.run(request)` returns raw text
and belongs to backend implementations, not bound agents.

**Advanced host controls.** Use `createAgentRunner` directly only when the host
needs raw output or selects the validator per invocation.
To identify the spec parser in an observed `output.validated` trace event, set
`validator: { id, revision }` on the built-in `createAgent` factory.

Built-in handles expose `readCounts()` for actual model and tool dispatches,
even with tracing off. Enabled traces default to the provider's `modelMetadata`;
`createLlmProvider` supplies it without connection details. To record application
observations before or during the model session, allocate `createRunObservations`
from the runner entry once per assignment. The application decides when a read
is authorized and its result is valid; a receipt alone does not establish
business acceptance.

`actor(...)` declares a topology entry; `system.spawn(behavior)` starts a live
actor. The deprecated `createActor(behavior)` only returns its argument. Pass
an existing behavior object directly (use `satisfies ActorBehavior<MyMessage>`
for contextual typing), or author a new one with the [`defineBehavior()`
builder](/api/define-behavior). Neither form spawns it.

## Where product logic belongs

| Owner | Responsibility | Retail analyst example |
| --- | --- | --- |
| Actor-Web | Run one assignment, enforce the granted tools and execution limits, parse the result, and report what happened. | The advisory session allows one model turn and grants no tools. |
| Product domain | Decide what facts mean and which candidate outputs are valid. Keep these rules testable without a model, clock, network, or runtime. | Calculate the largest sales increase; reject a weather record for the wrong date or an advisory citing an unavailable reference. |
| Product application | Decide what to read, in what order, with which permissions and budgets. Decide whether to accept a validated candidate. | Read sales, calculate the spike, read weather for that date, then ask for hypotheses. |
| Product adapters | Implement data and model ports. Keep credentials, transport, and provider-specific setup here. | A fixture or real data source can satisfy the same sales and weather read interfaces. |

**Public API test:** promote a mechanism when different products need the same
observable contract and Actor-Web can test it without importing their rules.
The validator identity qualifies: Actor-Web can report *which check ran* without
knowing what a valid retail citation is. A helper reused by two related examples
can stay private; sharing code does not by itself justify a package export.

## Map

- **[`defineBehavior`](/api/define-behavior)** — author a behavior (the builder, the
  handler shape, return results).
- **[Topology](/api/topology)** — declare nodes, actors, supervisors, tools, and
  the source factories each actor exposes.
- **[Runtimes](/api/runtimes)** — start a local runtime or serve a node.
- **[`@actor-web/testing`](/api/testing)** — analyze XState machines used by
  machine-based actors.

These pages document signatures. For the *why* behind each idea, see
[Concepts](/concepts/actors-and-behaviors).

::: info Scope
This reference covers the primary public surface. Lower-level exports (transport,
gateway internals, telemetry) are intentionally not yet documented here.
:::
