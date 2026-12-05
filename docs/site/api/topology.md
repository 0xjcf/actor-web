---
title: Topology
description: defineTopology, the actor/node/supervisor/tool DSL, and source factories.
---

# Topology

```ts
import { defineTopology, actor, node, supervisor, tool }
  from '@actor-web/runtime/topology';
```

## `defineTopology(input)`

```ts
defineTopology({
  contractVersion?: string;
  nodes: Record<string, NodeDefinition>;
  actors: Record<string, ActorDefinition>;
  supervisors?: Record<string, SupervisorDefinition>;
  subscriptions?: SubscriptionDefinition[];
  tools?: ToolReference[];
}): Topology
```

Declares the system's nodes, actors, supervisors, tool catalog, and event
subscriptions. Returns a typed topology whose `actors` carry source factories
(below).

### `subscriptions`

Declare which actors receive which actors' emitted events. The runtime wires
these on start and tears them down on stop (durable across restart).

```ts
subscriptions: [
  { from: 'compare', to: ['actorSystem', 'pipeline'], events: ['OUTCOME_RESOLVED'] },
]
```

`from` and `to` are checked against the topology's actor keys (`to` is one key or
an array for fan-out); `events` is type-checked against the `from` actor's
emitted-event types — a typo or an event the publisher never emits is a
compile-time error. The runtime combines repeat declarations for the same
`from`/`to` pair into one subscription with the union of event types. Omitting
`events` or using `events: []` in any declaration makes that pair unrestricted.
See [Subscriptions & events](/concepts/subscriptions-and-events).

## DSL builders

| Builder | Shape |
| --- | --- |
| `node(name)` | A runtime process. |
| `actor({ id, node, behavior, tools?, supervision?, gateway? })` | An actor placement. |
| `supervisor({ node, strategy, children })` | A restart group. `strategy`: `one-for-one` \| `one-for-all` \| `rest-for-one` \| `escalate`. |
| `tool(name)` | Declares a usable tool. |

`behavior` accepts an un-built builder (`defineBehavior(...)` — `.build()` is
optional and runs under the hood), a built behavior value
(`defineBehavior(...).build()`), or a factory. Pass the builder or plain value
for tool-free actors; reach for `actor.withTools<TRegistry>()` with a
`(defineBehavior) => …` factory only when the actor calls tools.

`supervision` is `{ strategy, maxRestarts, withinMs }`. See
[Supervision](/concepts/supervision).

## Source factories

Each actor in a topology exposes factories for UI consumption:

| Factory | Returns |
| --- | --- |
| `actor.readModel(opts)` | Read-only source: `snapshot`, `subscribe`, `subscribeEvent`. |
| `actor.source(opts)` | Unified read + command. |
| `actor.commands(opts)` | Command-capable `send` / `ask` surface using command-only gateway subscribe mode. |
| `actor.session(opts)` | Explicit `{ readModel, commands, close }` lifecycle bundle. |

`opts` is `GatewaySourceOptions` from `@actor-web/runtime/browser` — gateway config
(`{ gateway: { url, scope?, auth? }, streamId?, createSocket?, clientVersion? }`),
**not** actor identity. The actor identity comes from the topology path
(`topology.actors.<key>`). `gateway.scope.params` requests product filters
such as tenant or document IDs; a server resolver must validate and apply
those filters. Override `gateway.scope.kind` only for an intentional public
projection alias. See [Authentication and scope](/concepts/sources-and-gateway#authentication-and-scope).

Topologies also expose actor-key-first factories:
`topology.readModel(actorKey, opts)`, `topology.source(actorKey, opts)`,
`topology.commands(actorKey, opts)`, and `topology.session(actorKey, opts)`.
For [Ignite Element](/guides/ignite-element), `readModel(...)`, `source(...)`,
and `commands(...)` are all passed through `igniteCore({ source: ... })`.
Use `commands(...)` only when the host does not need gateway snapshots, emitted
events, or replay; use `.source(...)` when the same host needs reads and writes.
Pass a borrowed handle to `ignite-element/actor-web`, or a per-mount factory to
`ignite-element/actor-web/web` for an element-owned source.

## Address-based sources

For consumers outside the topology's TypeScript project:

```ts
import { createGatewayReadModelSource, createGatewayCommandSource }
  from '@actor-web/runtime/browser';
```
