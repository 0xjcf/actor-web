---
title: API Reference
description: Public packages, import paths, and migration notes for Actor-Web applications, extensions, and tools.
---

# API Reference

Actor-Web ships as a small set of packages and subpath entry points. Import from
the narrowest one that fits — browser code should not pull in Node entry points.
If you're starting an application, [choose your path](/getting-started/installation#choose-your-path)
before choosing imports.

## Primary application imports

For a **checkout** topology application, start with just the first two lines:

```ts twoslash
import { defineBehavior, startRuntime } from '@actor-web/runtime';
import { actor, defineTopology, node } from '@actor-web/runtime/topology';

// Only for a declared effect or a restart group.
import { tool, supervisor } from '@actor-web/runtime/topology';
// Instead of startRuntime when a host owns spawning and shutdown.
import { createActorSystem } from '@actor-web/runtime';
// Optional bounded assignment; omit createLlmProvider if you supply a provider.
import { createAgent, createLlmProvider } from '@actor-web/agent';
```

These ten **value imports** are the starting vocabulary, not the entire public
API. Use types such as `ActorRequest` and `ActorToolExecutor` when defining a
boundary; let `.on({ ... })` infer command replies inside an application.

- **Declare, then start.** `defineTopology` describes placements; `startRuntime`
  starts the runtime. Use `runtime.actors.counter` for a fixed actor or
  `await runtime.actors.ticket.instance(params)` for a family. In an embedded
  system, keep the ref returned by `system.spawn()`. Stop the owner when done.
- **Choose by recipient.** `send` directs a command; `ask` requests a reply;
  `emit` broadcasts a fact to subscribers. Pass a display-only UI a `readModel()`,
  not a command-capable ref.
- **Keep effects explicit.** Declare a `tool`, grant it to the actor, and supply
  the implementation from the host. A tool declaration is not a grant.
- **Run one assignment.** `agent.run()` returns parsed output. Use `agent.start()`
  when you need the raw result, observation, explicit validation, or settlement.

## Published versions

The npm examples use `@actor-web/runtime@0.3.0` and, when needed,
`@actor-web/testing@0.3.0`. The published `@actor-web/agent@0.2.2` has only
its root entry. It exports the lower-level `createAgentLoopBehavior` and
`createOpenAiCompatibleLlmProvider`, not the hosted `createAgent` API.
Published `@actor-web/lattice@0.2.2` routes notifications by event type; the
checkout routes them to each activation's `actorKey`.

For runtime `0.3.0`, use `.onMessage(handler)` instead of `.on({ ... })`, and use
`defineActorWebTopology`, `startActorWebNode`, `createActorWebClient`,
`createActorWebReadModelClient`, and `serveActorWebHttp` in place of the shorter
checkout names. The
[npm counter](/getting-started/your-first-actor#from-npm) and
[npm topology example](/getting-started/topology-and-runtime#from-npm)
show how these APIs fit together.

## Entry points

The reference below uses checkout names. Runtime subpaths are present in
`0.3.0` unless marked checkout only.

### Application and topology

| Import | Use for |
| --- | --- |
| `@actor-web/runtime` | Core: [`defineBehavior`](/api/define-behavior), `createActorSystem`, `startRuntime`, and messages. |
| `@actor-web/runtime/topology` | [`defineTopology`](/api/topology) and the `actor`/`node`/`supervisor`/`tool` DSL. |
| `@actor-web/agent` | **Checkout:** [`createAgent`](/guides/hosted-agent) for hosted assignments; optional `createLlmProvider` for the model adapter. |

### Hosts, adapters and integration contracts

These entries stay public for consumers with a specific need. They are not
additional ways to author an actor or run an ordinary assignment.

| Import | Use for |
| --- | --- |
| `@actor-web/runtime/source` | Platform-neutral source contracts and ref-backed factories, such as `createActorReadModelSource`; does not start a runtime. |
| `@actor-web/runtime/browser` | Browser-safe sources, clients, and worker hosts via `startNode` (no Node built-ins). |
| `@actor-web/runtime/node` | [`serveNode`](/api/runtimes), HTTP ingress — server only. |
| `@actor-web/runtime/event-sourcing` | `createEventStore`, `InMemoryEventStore`, and event-store types. |
| `@actor-web/runtime/definition` | **Checkout only.** `validateMachineDefinition` checks a limited XState v5 JSON profile. It does not execute or authorize a machine. |
| `@actor-web/agent/portable` | `AgentSpec` and `bindAgentSpec(runner, spec)` for binding to a custom `AgentRunner`. |
| `@actor-web/agent/runner` | `createAgentRunner` for a lower-level in-process executor. |
| `@actor-web/agent/zod` | Optional structured output parsing and assignment-aware validation. |
| `@actor-web/agent/terminal` | `createTerminalTraceReporter` for opt-in human-readable `trace.onEvent` output; `formatTerminalTraceEvent` to format a single event without writing. |

The hosted agent API and agent subpaths above require
[building from a checkout](/getting-started/installation#build-from-a-checkout).

### Extensions

| Import | Use for |
| --- | --- |
| `@actor-web/lattice` | [Artifact readiness and activation routing](/guides/lattice-readiness). |
| `@actor-web/labs-mesh` | Experimental mesh membership, actor directory propagation, and next-hop routing. |

### Operator and testing packages

| Import | Use for |
| --- | --- |
| `@actor-web/cli` | Host a topology or connect an operator shell using the `actor-web` binary; `createRuntimeHost` is the programmatic host. |
| `@actor-web/testing` | [State-machine analysis and adapter conformance checks](/api/testing). |

The unscoped `actor-web` workspace root is private; it is not the package
to install for the `actor-web` binary.

## Migrating existing imports

In this checkout import all topology declarations from `@actor-web/runtime/topology`.
If you imported `actor`, `node`, `supervisor`, or `defineTopology` from the
runtime root, change the import path, not the call. If you used
`defineActorWebTopology`, use `defineTopology` from `/topology`. The older
imports still work; no runtime or wire migration is needed.

For platform or provider code, use `startNode` instead of `startActorWebNode`
and `LLM_TOOL_NAME` instead of
`ACTOR_WEB_LLM_TOOL_NAME` (the tool is still named `"llm"`).

For a gateway-backed projection, use `createGatewayReadModelSource`; for a
command-capable gateway source use `createGatewayCommandSource`. The ref-backed
`createActorReadModelSource` and `createActorCommandSource` keep the ref's
contract. Replace caller-selected `ask<Reply>(message)` with `ask(message)`
and declare the reply in the [producer's behavior](/api/define-behavior#reply-types).
`ActorMessageOf<T>` extracts the message from an actor descriptor; `ActorMessage`
is the base envelope, not a replacement for the extractor.

Agent migrations depend on **both** the installed version and the import path:

| Previous import | Use in the checkout | What changes |
| --- | --- | --- |
| `createAgent` from `@actor-web/agent/runner` (deprecated checkout alias) | `createAgent` from `@actor-web/agent` | Same hosted factory. Do **not** substitute `createAgentRunner`, which creates a raw executor. |
| `createAgent` from `@actor-web/agent/portable` (deprecated checkout alias) | `bindAgentSpec(runner, spec)` from `@actor-web/agent/portable` | Same binding function; your runner still owns execution. |
| `createOpenAiCompatibleLlmProvider` from `@actor-web/agent` (npm `0.2.2`) | `createLlmProvider` from `@actor-web/agent` | The old factory name is absent in the checkout, not a deprecated alias. |
| `OpenAiCompatibleLlmProviderOptions` from `@actor-web/agent` (npm `0.2.2`) | `LlmProviderOptions` from `@actor-web/agent` | The old type name is absent. Both take `endpoint` and `model`; the checkout also accepts `parallelToolCalls` and `reasoningSummary`. |

## Actor runtime or agent runner?

Use `startRuntime()` when a topology owns actor placement, or `createActorSystem()`
and `system.spawn()` when an embedding host owns actor lifecycles.
Use `createAgent()` for a separate, bounded assignment. The
[hosted agent guide](/guides/hosted-agent) runs a complete assignment offline.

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
- **[`@actor-web/testing`](/api/testing)** — analyze XState machines and check
  application adapters against conformance contracts.

These pages document signatures. For the *why* behind each idea, see
[Concepts](/concepts/actors-and-behaviors).

::: info Scope
This reference covers the primary public surface. Lower-level exports (transport,
gateway internals, telemetry) are intentionally not yet documented here.
:::
