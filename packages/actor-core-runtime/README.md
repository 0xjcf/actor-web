# @actor-web/runtime

> **Pure actor model runtime for JavaScript/TypeScript** — location-transparent actors across local and directly connected runtime nodes, supervision trees, and message-only communication, inspired by Erlang/OTP. Dynamic membership and production multi-machine transport remain roadmap work; see the [external transport status](https://github.com/0xjcf/actor-web/blob/main/docs/spikes/actor-web-external-transport-design.md).

**📚 Documentation: [0xjcf.github.io/actor-web](https://0xjcf.github.io/actor-web/)**

## Install

<!-- Published quick start uses the 0.3.0 runtime API; the entry-point map below tracks package.json exports for the checkout. -->

```bash
npm install @actor-web/runtime@0.3.0
```

## Quick start

Save this as `counter.mjs` and run `node counter.mjs`. It prints `1` and exits.

```js
import { createActorSystem, defineBehavior } from '@actor-web/runtime';

const counterBehavior = defineBehavior()
  .withContext({ count: 0 })
  .onMessage(({ message, context }) => {
    if (message.type !== 'INCREMENT') return;
    const count = context.count + 1;
    return { context: { count }, reply: count };
  });

const system = createActorSystem({ nodeAddress: 'local' });
await system.start();

try {
  const counter = await system.spawn(counterBehavior, { id: 'counter' });
  console.log(await counter.ask({ type: 'INCREMENT' })); // 1
} finally {
  await system.stop();
}
```

For applications where the runtime owns the actors, declare a topology and let it own
placement, lifecycle, and event wiring. See the
[npm topology example](https://0xjcf.github.io/actor-web/getting-started/topology-and-runtime#from-npm).

## Entry points

<!-- Public entry points from package.json exports; keep import names and responsibilities aligned. -->

This table uses the checkout's API names. In npm `0.3.0`, use
`defineActorWebTopology`, `startActorWebNode`, `createActorWebClient`,
`createActorWebReadModelClient`, and `serveActorWebHttp` in place of the shorter
names below. The `/definition`, `/execution`, and `/transport` entries and
`.on({ ... })` are not in npm `0.3.0`.
See the [API version notes](https://0xjcf.github.io/actor-web/api/#published-versions).

| Import | Use for |
| --- | --- |
| `@actor-web/runtime` | Portable behavior, actor system, ref, message, and tool contracts; use `defineBehavior` and `startRuntime` for a topology or `createActorSystem` for host-owned spawning |
| `@actor-web/runtime/source` | Platform-neutral source contracts and `createActorSource`, `createActorCommandSource`, `createActorReadModelSource` for caller-owned actor refs |
| `@actor-web/runtime/topology` | `defineTopology`, `actor`, `node`, `supervisor`, `tool`, and topology/descriptor types — declarative, import-safe topology definitions |
| `@actor-web/runtime/node` | `serveNode`, `serveHttp`, the gateway hub, and Node filesystem/provider adapters |
| `@actor-web/runtime/browser` | `startNode` for browser/worker nodes, plus gateway clients and gateway-backed sources |
| `@actor-web/runtime/execution` | Command admission, receipts and traces, tool delivery, and checkpoint contracts |
| `@actor-web/runtime/transport` | Custom transport and router contracts, adapters, peer discovery/auth, status, and telemetry |
| `@actor-web/runtime/event-sourcing` | `createEventStore`, `InMemoryEventStore`, and event-store types |
| `@actor-web/runtime/definition` | Checkout only: bounded validation of a limited XState v5 JSON definition profile; no runtime startup |

In a checkout, start with `defineBehavior`, `startRuntime`, `defineTopology`,
`actor`, and `node`. Use the runtime root for the core factories even in
browser and worker bundles. All topology declarations are only on `/topology`;
add `tool` for effects or `supervisor` for a restart group. See
[migrating existing imports](https://0xjcf.github.io/actor-web/api/#migrating-existing-imports)
for removed aliases and the supported adapter and testing paths.

The source-only entry observes an existing actor; it does not create a host,
start a transport, or take over actor shutdown. Releasing a source subscription
ends that observation only. The application still owns the actor and runtime.

## Declarative definition validation

<!-- Public contract and supported profile from src/definition.ts. -->

`validateMachineDefinition(source, options)` accepts **JSON text**, not an
arbitrary JavaScript object. It returns a deeply frozen success or first-failure
result, tagged `xstate-v5-flat-v1`. The optional entry has no runtime imports and
does not construct/start an actor, evaluate actions/guards, load modules or call
tools. Existing `withMachine()` and `system.spawn()` contracts are unchanged.

```typescript
import { validateMachineDefinition } from '@actor-web/runtime/definition';

const result = validateMachineDefinition(
  JSON.stringify({
    id: 'inspection',
    initial: 'idle',
    states: {
      idle: {
        on: {
          INSPECT: {
            target: 'complete',
            actions: { type: 'record', params: { label: 'inspection requested' } },
          },
        },
      },
      complete: { type: 'final' },
    },
  }),
  {
    // Example caller-selected validation budgets, not worker execution grants.
    limits: { maxInputBytes: 16_384, maxDepth: 16, maxStates: 16, maxTransitions: 32 },
    bindings: { actions: { record: { label: 'string' } }, guards: {} },
  }
);

if (!result.ok) {
  console.log(result.issue.code, result.issue.path, result.issue.message);
}
```

### Supported profile

- Root fields: required `id`, `initial`, nonempty `states`, and optional literal
  object `context`. Context may contain nested JSON data with finite numbers.
- Flat atomic/final states; optional `entry`/`exit` named actions and `on` event
  maps. Final states cannot declare `on`.
- Exact external event names and sibling-state targets. A transition is a target
  string or an object with `target`, `guard`, and/or `actions`; at least a target
  or actions is required. Nonempty ordered transition alternatives are supported.
- Actions are one named reference or a nonempty array. A guard is one named
  reference. References are strings or `{ type, params? }`, not code.
- IDs, state names and binding/parameter names match
  `[A-Za-z][A-Za-z0-9_-]*`. Event names additionally allow `.`, `:` and `-`, but
  not wildcards or the reserved `xstate.` prefix.
- Binding manifests are **trusted data-only configuration**, not user-generated
  grants or actual implementations. Each binding declares exact required
  parameter fields of type `string`, `boolean`, finite `number`, or safe
  `integer`. `{}` declares no parameters; omitted params or an empty object
  work for such a binding. Extra/missing fields refuse. This is not JSON Schema.

All four limits are explicit positive safe integers. `maxDepth` counts nested
objects/arrays, including the root, and cannot exceed 64. Byte accounting uses
UTF-8; depth is checked before native JSON parsing. State and transition bounds
are inclusive; each alternative counts as a transition. Trusted callers choose
practical byte/state/transition limits and bounded manifests appropriate to their
environment. Input byte/depth bounds also constrain literal data and action lists.

Duplicate decoded JSON keys (including escaped aliases), `__proto__`,
`constructor` and `prototype` keys anywhere in source data, and non-finite
numbers refuse. No coercion or field stripping occurs. Diagnostics are stable
codes with JSON Pointer paths where available; parsing/key-preflight errors use
the empty path and do not echo parser exceptions or source values.

Unknown fields and unsupported structural features return `unsupportedConstruct`;
malformed identifiers and reference shapes return `invalidDefinition`.
Hierarchy, parallel/history states, root transitions, invocations, timers,
eventless transitions, dynamic expressions, built-in action descriptors and
custom function bodies are outside this profile. An unsupported result is not
a claim that the source is invalid in full XState.

### What success does not prove

Success reports `structure` and `bindingManifest` as `passed`, but
`implementationBinding`, `authorization` and `behavior` as `notChecked`. Types
are XState-consumable; returned values are deeply frozen at runtime. A trusted
host may subsequently bind the exact definition to reviewed implementations,
after its own admission and effect checks. Manifest membership alone proves
neither that an implementation exists nor that it is allowed to run.

Product rules (role grants, workspace ownership, SDLC gates, independence and
CRUD policy) belong to the consuming application. Revalidate the exact revision
and current permissions at authoritative admission; browser feedback is not a
grant. Runtime tool/host fences remain necessary during execution.

Behavioral qualification must separately record the exact graph, bindings,
bounded scenarios/properties, assumptions and unchecked cases. This validator
does not prove termination, liveness, business correctness or sandbox isolation.
Even a structurally valid graph can invoke unsafe trusted bindings or repeatedly
receive events. Rejecting eventless transitions does not make arbitrary action
implementations safe; ordinary event-loop timeouts cannot fence synchronous
infinite loops.

## What you get

- **Unified behavior builder** — one `defineBehavior()` API for stateless,
  context-based, and XState-machine actors, with full type inference from
  message unions through to UI sources.
- **OTP-style handler returns** — `{ context, reply, emit }`: update state,
  answer an `ask`, broadcast domain events to subscribers.
- **Topology-declared runtime** — declare nodes, actors, supervisors, and
  inter-actor `subscriptions` once; the runtime wires them on every start.
- **Supervision** — `serveNode`, `startNode`, and in-process `startRuntime`
  enforce each started node's supervisor groups and per-actor policies. See
  [Supervision & fault tolerance](https://0xjcf.github.io/actor-web/concepts/supervision)
  for the group strategies and limits.
- **Bounded mailboxes** — FIFO per-actor processing with configurable
  backpressure (drop, park, or fail on overflow).
- **Tool ports** — actors declare the capabilities they need; concrete
  adapters are injected at the runtime boundary via a per-actor allow-list,
  keeping behavior logic free of direct I/O.
- **Transports & gateway** — WebSocket transports for Node and browser nodes,
  plus a projection gateway for UI read models and commands.
- **Test utilities** — `system.enableTestMode()` and `system.flush()` stay on
  the actor system. Observe emitted events with `collectActorEvents` from
  `@actor-web/testing`.

## Delivery semantics (read this)

<!-- Actor delivery from src/actor-system-impl.ts and wire acknowledgements from src/transport/transport-core.ts. -->

Actor `send` is **at-most-once** by default. A resolved send does not confirm
delivery or handler completion. The built-in transport can retry unacknowledged
runtime frames, including frames carrying remote actor sends. That wire ACK is
not an actor reply. Use `ask` with a timeout when you need a reply; a timeout
does not prove that the command didn't run. See
[Transport delivery guarantees](https://0xjcf.github.io/actor-web/concepts/transport#delivery-guarantees).

Mail waiting for a stopped actor is not delivered to a replacement at the
same address. Stopping does not cancel handler code that is already running.
Await `stop()` before respawning at the same address; `spawn()` rejects while
the previous actor's teardown is still in progress.
Actor restarts begin from the behavior's initial context — durable state
belongs in external stores, re-derived in `onStart`.

A `defineBehavior()` message handler receives `message` and `context`. Return
`{ reply }` to answer a request. For work that completes later, retain a pending
operation ID and handle its completion in a separate message. Do not await a
child's `ref.ask()` from the handler: browser runtimes can queue that request
behind the turn waiting for it. Host-side `ref.ask(...)` is unchanged.

A non-agent actor can opt in to a toolbox via `.withTools<TRegistry>()`;
registration and per-actor access are still configured by the host.

## Part of Actor-Web

This package is the runtime for the
[Actor-Web framework](https://github.com/0xjcf/actor-web). Companion packages:

- [`@actor-web/testing`](https://www.npmjs.com/package/@actor-web/testing) —
  machine analysis and test helpers.
- [`@actor-web/agent`](https://www.npmjs.com/package/@actor-web/agent) — LLM
  tool and agent-loop utilities for runtime hosts.
- [`@actor-web/lattice`](https://www.npmjs.com/package/@actor-web/lattice) —
  artifact and dependency coordination for stigmergic workflows.

## License

MIT
