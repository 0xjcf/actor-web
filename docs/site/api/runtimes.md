---
title: Runtimes
description: Start a local runtime or serve a node — startRuntime, serveNode.
---

# Runtimes

A topology is inert until it runs. There are two ways to run one.

## `startRuntime(topology, opts?)`

```ts
import { startRuntime } from '@actor-web/runtime';

const runtime = await startRuntime(topology, { tools });
```

Runs the topology (or the subset selected by `opts.nodes`) in-process. Each
started node wires its own subscriptions and supervisor groups. A cross-node
subscription only forwards events while its endpoints are running and connected;
selecting just one endpoint does not start the other one.

Returns a started runtime with:

| Member | Purpose |
| --- | --- |
| `runtime.actors.<key>` | Application access: `send` / `ask` for fixed actors, `.instance(params)` for families, and source factories such as `readModel()` for fixed actors. |
| `runtime.nodes.<node>.system` | The underlying `ActorSystem` (e.g. for `subscribe`). |
| `runtime.stop()` | Graceful shutdown. |

Refs from `system.spawn(behavior)`, topology lookups, and command sources
carry the behavior's context, commands, and replies. For address-based lookup,
use an address supplied by the actor's producer:

```ts
const counter = await system.lookup(topology.actors.counter.address);
const count = await counter?.ask({ type: 'READ' }); // number | undefined
```

A spawned ref's `address` and a parameterized descriptor's
`resolveAddress(params)` also preserve the contract. A plain string or
`ActorAddress` gives you a dynamic ref with `unknown` context and replies.
Narrow or validate them before use. Shared topology types are compile-time
contracts, not runtime validation of peer data.

## `serveNode(topology, opts)` <Badge type="warning" text="node" />

```ts
import { serveNode } from '@actor-web/runtime/node';

const node = await serveNode(topology, {
  node: 'worker',
  peers: { server: serverUrl },
  connect: ['server'],
  gateway: { expose: ['taskBoard'] },
});
```

Serves one node of a topology with optional inter-node **transport** and a
consumer **gateway**. Use this for multi-process / multi-machine deployments.
Access a fixed actor owned by this node through `node.actors.<key>.require()`;
select an on-demand actor through `node.actors.<key>.instance(params)`.

- `transport.listen` — open a listener for incoming runtime peers. A
  dial-only node can omit it (see [Transport](/concepts/transport)).
- `peers` / `connect` — static peer wiring, using topology node keys. Check
  `getPeerStatus(nodeAddress).connected` to confirm the connection.
- `gateway.expose` — which actor keys the built-in gateway resolver exposes,
  not per-user authorization. See [Authentication and scope](/concepts/sources-and-gateway#authentication-and-scope).

## `serveHttp(...)` <Badge type="warning" text="node" />

A REST ingress adapter that maps HTTP routes onto actor `send`/`ask`, for
exposing actors over HTTP. `serveHttp(node).for(topology.actors.counter)`
gives route handlers a `context.actor` with the counter's commands and replies,
even when other actors in the topology use different protocols.

## See also

- [Topology](/api/topology) · [Sources & the gateway](/concepts/sources-and-gateway)
