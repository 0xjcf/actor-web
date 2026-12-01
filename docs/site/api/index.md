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
| `@actor-web/agent` | `createAgent` for hosted assignments; `createLlmProvider` for the model adapter. `createAgentLoopBehavior` is the lower-level loop. |
| `@actor-web/agent/portable` | `AgentSpec` and `bindAgentSpec(runner, spec)` for binding to a custom `AgentRunner`. |
| `@actor-web/agent/runner` | `createAgentRunner` for a lower-level in-process executor. |
| `@actor-web/agent/zod` | Optional structured output parsing and assignment-aware validation. |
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
`createActorReadModelSource` and `createActorCommandSource` keep the ref's
contract. Replace caller-selected `ask<Reply>(message)` with `ask(message)`
and declare the reply in the [producer's behavior](/api/define-behavior#reply-types).
`ActorMessageOf<T>` extracts the message from an actor descriptor; `ActorMessage`
is the base envelope, not a replacement for the extractor.

## Actor runtime or agent runner?

```ts
import { createAgent, createLlmProvider } from '@actor-web/agent';

// Host the actors that own shipment state and process lifecycle messages.
const runtime = await startRuntime(shipmentTopology);

// Ask a specialist to investigate one shipment; it does not own that lifecycle.
const provider = createLlmProvider({
  endpoint: 'http://127.0.0.1:8000/v1/chat/completions',
  model: 'Inkling-2-Mini-4bit',
});
const inquiry = createAgent({ ...options, spec: inquirySpec, provider });
const task = { tracking_id: shipmentId };
const handle = inquiry.start(task, { signal, evidence: { assignmentId, revision: 1 } });
const answer = await handle.validateOutput();
```

An `AgentSpec` describes the purpose, system prompt, requested tools, and output
parser. The host supplies the provider, `grants`, execution limits, and optional
`toolHandlers`. A tool must be declared in `spec.tools`, implemented, and
granted to be available. `createAgent` binds the spec once. Construction starts
no actor; each admitted assignment starts a fresh session.

Use `agent.run({ ...task, signal })` for typed output from the spec. Use
`agent.start(task, { signal })` for raw `handle.result`, trace snapshots, and
settlement. Call `handle.validateOutput()` to run the same parser against the
bound task, or pass a custom parser instead. Validation runs at most once per
handle; awaiting raw output does not validate it. Add
`evidence: { assignmentId, revision }` only when you need local receipts.

For a custom execution backend, use `bindAgentSpec(runner, spec)` from
`@actor-web/agent/portable`. `createAgentRunner` remains available as a
lower-level raw executor; applications using the built-in host do not need it.
The old `/runner` and `/portable` `createAgent` exports are deprecated aliases
for their respective operations. Neither is another execution mode of root `createAgent`.

`actor(...)` declares a topology entry; `system.spawn(behavior)` starts a live
actor. The deprecated `createActor(behavior)` only returns its argument. Pass
an existing behavior object directly (use `satisfies ActorBehavior<MyMessage>`
for contextual typing), or author a new one with the [`defineBehavior()`
builder](/api/define-behavior). Neither form spawns it.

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
