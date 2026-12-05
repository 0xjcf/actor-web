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

The reference below uses **checkout** names and paths. Some of these subpaths
existed in npm `0.3.0`, but their exports differ; follow the pinned examples
above when using that version.

### Application and topology

| Import | Use for |
| --- | --- |
| `@actor-web/runtime` | Portable core: [`defineBehavior`](/api/define-behavior), `createActorSystem`, `startRuntime`, and behavior, ref, message, and tool contracts. |
| `@actor-web/runtime/topology` | [`defineTopology`](/api/topology), the `actor`/`node`/`supervisor`/`tool` DSL, and topology and descriptor types. |
| `@actor-web/agent` | [`createAgent`](/guides/hosted-agent), `createLlmProvider`, and shared provider, trace, and hosted-run contracts. |

### Hosts, adapters and integration contracts

These entries stay public for consumers with a specific need. They are not
additional ways to author an actor or run an ordinary assignment.

| Import | Use for |
| --- | --- |
| `@actor-web/runtime/source` | Ref-backed sources and source contracts, such as `createActorReadModelSource`; does not start a runtime. |
| `@actor-web/runtime/browser` | Gateway clients and gateway-backed sources, plus `startNode` for browser/worker nodes. |
| `@actor-web/runtime/node` | Server-side [`serveNode`](/api/runtimes), `serveHttp`, gateway hub, filesystem, and Node provider adapters. |
| `@actor-web/runtime/execution` | **Checkout only.** Command admission, execution receipts and traces, tool delivery, and checkpoint contracts. |
| `@actor-web/runtime/transport` | **Checkout only.** Custom transport and router contracts, peer discovery/auth, projection and peer status, telemetry, and MessagePort/BroadcastChannel/WebRTC adapters. |
| `@actor-web/runtime/event-sourcing` | `createEventStore`, `InMemoryEventStore`, and event-store types. |
| `@actor-web/runtime/definition` | **Checkout only.** `validateMachineDefinition` checks a limited XState v5 JSON profile. It does not execute or authorize a machine. |
| `@actor-web/agent/loop` | `createAgentLoopBehavior`, `createLlmToolRegistry`, `LLM_TOOL_NAME`, and the protocol for hosts that drive an agent actor directly. |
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
| `@actor-web/cli` | Host a topology or connect an operator shell using the `actor-web` binary. Embed with `createRuntimeHost` or `createRuntimeHostFromFile` and operate it with `executeCommand`. |
| `@actor-web/testing` | [Actor test helpers, state-machine analysis, and adapter conformance checks](/api/testing). |

The unscoped `actor-web` workspace root is private; it is not the package
to install for the `actor-web` binary.

## Migrating existing imports

These are **breaking import changes** in the checkout, not deprecations that
leave the old exports available. They do not rewrite actor messages or require a
wire migration. Keep the older imports if you are running the pinned npm
examples above.

### Runtime and adapter migrations

| If you imported… | Use in the checkout |
| --- | --- |
| `actor`, `defineTopology`, `node`, `supervisor`, `tool`, `Topology`, or topology descriptor types from the runtime root | `@actor-web/runtime/topology`. Replace `defineActorWebTopology` with `defineTopology`; use names such as `TopologyInput`, `ActorDefinition`, and `ActorMessageOf<T>` instead of the old `ActorWeb…` aliases. |
| `defineBehavior`, `createActorSystem`, or `startRuntime` from `/browser` | `@actor-web/runtime`. The same core factories work in browser and worker bundles; there is no browser-only copy. |
| `startActorWebNode`, `createActorWebClient`, or `createActorWebReadModelClient` | `startNode`, `createClient`, or `createReadModelClient` from `@actor-web/runtime/browser`. `startNode` still starts a browser/worker topology node. |
| `createActorWebReadModelSource`, `createActorWebCommandSource`, `createActorWebSource`, `createActorWebTraceSource`, or `createActorWebSourceHandle` for a gateway connection | `createGatewayReadModelSource`, `createGatewayCommandSource`, `createGatewaySource`, `createGatewayTraceSource`, or `createSourceHandle` from `@actor-web/runtime/browser`; use the corresponding `Closable…` types there. |
| Ref-backed source factories from the root or another entry | `createActorReadModelSource`, `createActorCommandSource`, or `createActorSource` from `@actor-web/runtime/source`. These work with a ref the host already owns, not a gateway URL. |
| `serveActorWebHttp`, `serveNode`, the gateway hub, or filesystem/provider adapters | `serveHttp`, `serveNode`, or the adapter-specific contract from `@actor-web/runtime/node`. Keep these out of a browser bundle. |
| Command admission, execution receipts, checkpoint store contracts, or tool-delivery contracts from the root, `/browser`, or `/node` | `@actor-web/runtime/execution`. The Node filesystem checkpoint implementation remains on `/node`; shared store types and the in-memory store are on `/execution`. |
| Transport factories/contracts, peer discovery and auth, transport/projection status, or telemetry from the root, `/browser`, or `/node` | `@actor-web/runtime/transport`. The Node JSONL telemetry sink remains on `/node`. |
| Event-store or definition contracts from a broad entry | `@actor-web/runtime/event-sourcing` or `@actor-web/runtime/definition`, respectively. |

Use `ActorMessageOf<T>` from `/topology` to extract the message from a
descriptor; the root `ActorMessage` is the base envelope. For callers migrating
from `ask<Reply>(message)`, use `ask(message)` and declare the reply in the
[producer's behavior](/api/define-behavior#reply-types).

The old `createActor(behavior)` identity helper is gone: pass the behavior
directly. Concrete actor implementations, registry and request/response
plumbing, and fluent builder implementation classes aren't public construction
APIs. Use `defineBehavior`, inferred types or `BuiltActorBehavior`, and
`createActorSystem` with public refs and interfaces. Use `defineTransport` or
`MessageTransport` rather than the concrete WebSocket adapters or wire-frame
validators. There's no `/advanced` compatibility entry; don't replace removed
imports with private package paths.

### Agent, operator, and testing migrations

| Previous import | Use in the checkout | What changes |
| --- | --- | --- |
| `createAgent` from `@actor-web/agent/runner` (removed alias) | `createAgent` from `@actor-web/agent` | Same hosted factory. `createAgentRunner` stays on `/runner` and creates a raw executor. Import shared `AgentRunnerError`, limits, and evidence/settlement contracts from the agent root. |
| `createAgent` from `@actor-web/agent/portable` (removed alias) | `bindAgentSpec(runner, spec)` from `@actor-web/agent/portable` | Same binding function; your runner still owns execution. |
| `createAgentLoopBehavior`, `createActorAgentTools`, `createActorAgentToolRegistry`, or `ACTOR_WEB_LLM_TOOL_NAME` from the agent root | `createAgentLoopBehavior`, `createLlmToolRegistry`, and `LLM_TOOL_NAME` from `@actor-web/agent/loop` | The tool is still named `"llm"`. Provider contracts stay at the root; use `ModelToolDefinition` instead of `ActorAgentToolDefinition`. |
| `createOpenAiCompatibleLlmProvider` from `@actor-web/agent` (npm `0.2.2`) | `createLlmProvider` from `@actor-web/agent` | The old factory name is absent in the checkout, not a deprecated alias. |
| `OpenAiCompatibleLlmProviderOptions` from `@actor-web/agent` (npm `0.2.2`) | `LlmProviderOptions` from `@actor-web/agent` | The old type name is absent. Both take `endpoint` and `model`; the checkout also accepts `parallelToolCalls` and `reasoningSummary`. |

Replace `createEventCollectorBehavior` and `system.spawnEventCollector()` with
[`collectActorEvents(readModel)`](/api/testing)
from `@actor-web/testing`. Use that package's conformance checks for host
adapters. The old runtime timer and embedded-host demo fixtures are private,
not re-exported by testing. Tests can control time with their test runner's
clock and use `system.flush()` to wait for in-flight actor work.

The CLI's low-level module loader, `splitExecScript`, and package metadata
helpers are private. Use `createRuntimeHostFromFile` to load and start a
topology, `executeCommand` for individual commands, `actor-web serve --exec`
for scripts, and `getCLIInfo` for public metadata. Lattice's metadata keys
and `stableStringify` are also private; declare with `lattice` and `dependsOn`,
inspect with `collectLatticeActors`, `collectLatticeRegistrations`, or
`collectLatticeSubscriptions`, and use `createContentHash` when you need to hash
artifact content.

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
actor. Pass an existing behavior object directly (use `satisfies ActorBehavior<MyMessage>`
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
This reference covers primary imports and how to find the supported integration
contracts. Runtime implementation internals are not part of the public API.
:::
