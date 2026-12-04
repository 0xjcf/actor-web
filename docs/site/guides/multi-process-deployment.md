---
title: Multi-process deployment
description: Run one topology across several nodes with serveNode, transport, and a gateway.
---

# Multi-process deployment

A topology can run across several **nodes**, each owning a set of actors. A
Node.js server or worker can own actors with `serveNode`; a browser that only
renders projections and sends commands is a gateway client, not a runtime peer.

## Run the logistics example in two terminals

From the Actor-Web checkout, start the server and wait for
`LOGISTICS_SERVER_READY`:

```sh
pnpm examples:logistics:server
```

In a second terminal, give the worker the server's `transportUrl` from that
ready line (shown here with the default loopback address):

```sh
ACTOR_WEB_SERVER_TRANSPORT_URL=ws://127.0.0.1:4102 pnpm examples:logistics:worker
```

After `LOGISTICS_WORKER_READY`, check that `transport.workerConnected` is `true`
at the server's REST endpoint:

```sh
curl -fsS http://127.0.0.1:4100/runtime/status
```

This is a single-machine, two-process demo. `/runtime/status` and the environment
variable above are provided by the logistics example, not by `serveNode`.
See the [logistics walkthrough](https://github.com/0xjcf/actor-web/blob/main/docs/examples/ignite-element-host.md)
for the browser UI and shipment flow.

## Wire your own nodes

The following entrypoints share a topology definition, not a running node
object. In this example the `coordinator` owns `taskBoard` and listens first;
the `worker` owns `plannerAgent` and dials the coordinator.

```ts
// coordinator.ts
import { serveNode } from '@actor-web/runtime/node';
import { topology } from './topology.js';

const coordinator = await serveNode(topology, {
  node: 'coordinator',
  transport: { listen: { host: '127.0.0.1', port: 4102 } },
  gateway: { expose: ['taskBoard'] },
});

console.log('Gateway URL:', coordinator.getGatewayUrl());
```

```ts
// worker.ts
import { serveNode } from '@actor-web/runtime/node';
import { topology } from './topology.js';

const coordinatorUrl = process.env.COORDINATOR_TRANSPORT_URL;
if (!coordinatorUrl) {
  throw new Error('Set COORDINATOR_TRANSPORT_URL to the coordinator transport URL.');
}

const worker = await serveNode(topology, {
  node: 'worker',
  peers: { coordinator: coordinatorUrl },
  connect: ['coordinator'],
});

console.log('Connected peers:', worker.transport.getConnectedNodes());
```

Start the coordinator first, then run the worker with
`COORDINATOR_TRANSPORT_URL=ws://127.0.0.1:4102`. Across machines, configure a
reachable listen interface and give the worker a routable transport URL, not
`127.0.0.1`. See [Production operations](/operations/production) for deployment
responsibilities.

## Two edges, two jobs

- **Transport** (`transport.listen`, `peers`, `connect`) — runtime-to-runtime
  actor messaging between nodes. A worker that only dials a peer does not need a
  listener. See [Transport](/concepts/transport).
- **Gateway** (`gateway.expose`) — the consumer edge a browser/UI connects to for
  projections and commands. See
  [Sources & the gateway](/concepts/sources-and-gateway).

They're independent: a node can have transport without a gateway (a pure worker)
or a gateway without peers (a single-node server).

## Resolving remote actors

Once the worker is connected, the coordinator can resolve its actor by address
over the same connection. Handle the case where the actor is not available:

```ts
const planner = await coordinator.system.lookup(topology.actors.plannerAgent.address);
if (!planner) {
  throw new Error('The worker planner actor is not available.');
}
await planner.ask({ type: 'PLAN_TASK', taskId });
```

## Operational notes

- Messages cross a wire — keep them **JSON-serializable**.
- Actor `send` is **at-most-once**; a resolved send does not confirm delivery.
  See [Transport delivery guarantees](/concepts/transport#delivery-guarantees).
- Put durable state in adapters/stores so a node restart doesn't lose it.
- Call `node.stop()` from the process shutdown handler.
