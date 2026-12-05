---
title: Multi-process deployment
description: Run one topology across several nodes with serveNode, transport, and a gateway.
---

# Multi-process deployment

A topology can run across several **nodes**, each owning a set of actors. A
Node.js server or worker can own actors with `serveNode`; a browser that only
renders projections and sends commands is a gateway client, not a runtime peer.

## Run the logistics example in two terminals

After [building from a checkout](/getting-started/installation#build-from-a-checkout),
start the server and wait for `LOGISTICS_SERVER_READY`. Its JSON lists three
different endpoints: `restUrl`, `gatewayUrl`, and `transportUrl`.

```sh
pnpm examples:logistics:server
```

In a second terminal, give the worker the server's `transportUrl` from that
ready line (shown here with the default loopback address):

```sh
ACTOR_WEB_SERVER_TRANSPORT_URL=ws://127.0.0.1:4102 pnpm examples:logistics:worker
```

`LOGISTICS_WORKER_READY` means the worker started. Check that
`transport.workerConnected` is `true` at the server's `restUrl`, using the
actual URL printed when ports are overridden:

```sh
curl -fsS http://127.0.0.1:4100/runtime/status
```

Stop the worker with Ctrl-C while leaving the server up. `/runtime/status`
should report `workerConnected: false`; restart the worker with the same
transport URL and wait for `true` again. The automated test also submits a
shipment after restart and checks that the worker assigns a route. Stop the
worker, then the server, when finished.

This is a single-machine demo. `/runtime/status` and the environment variable
above belong to Logistics, not `serveNode`. For the browser UI and shipment
flow, see the [Logistics browser smoke test](/guides/ignite-element#try-the-logistics-browser-demo).

## Wire your own nodes

Save these three TypeScript examples under `docs/site/` in a checkout. Run
them from the repository root with Node.js 22.18 or later. The two processes
import the same topology definition; they do not share a running node.

### `topology.mts`

```ts twoslash include deployment-topology
// @filename: topology.mts
import { defineBehavior } from '@actor-web/runtime';
import { actor, defineTopology, node } from '@actor-web/runtime/topology';

const taskBoard = defineBehavior<{ type: 'READ_TITLE' }>()
  .withContext({ title: 'Task board' })
  .on({ READ_TITLE: ({ context }) => ({ reply: context.title }) });

const planner = defineBehavior<{ type: 'PLAN_TASK'; taskId: string }>()
  .on({ PLAN_TASK: ({ message }) => ({ reply: `Plan for ${message.taskId}` }) });

export const topology = defineTopology({
  nodes: { coordinator: node('coordinator'), worker: node('worker') },
  actors: {
    taskBoard: actor({ id: 'task-board', node: 'coordinator', behavior: taskBoard }),
    plannerAgent: actor({ id: 'planner', node: 'worker', behavior: planner }),
  },
});
```

### `coordinator.mts`

```ts twoslash
// @allowImportingTsExtensions: true
// @noEmit: true
// @include: deployment-topology
// @filename: coordinator.mts
// ---cut---
import { serveNode } from '@actor-web/runtime/node';
import { topology } from './topology.mts';

const coordinator = await serveNode(topology, {
  node: 'coordinator',
  transport: { listen: { port: Number(process.env.COORDINATOR_TRANSPORT_PORT ?? 4102) } },
  gateway: { expose: ['taskBoard'] },
});

try {
  console.log('Transport URL:', coordinator.getTransportUrl());
  console.log('Gateway URL:', coordinator.getGatewayUrl());
  await new Promise<void>((resolve) => {
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
  });
} finally {
  await coordinator.stop();
}
```

### `worker.mts`

The worker resolves the coordinator's actor by its typed address. If the peer
hasn't connected or the actor isn't available, the example reports that
instead of assuming the address is live.

```ts twoslash
// @allowImportingTsExtensions: true
// @noEmit: true
// @include: deployment-topology
// @filename: worker.mts
// ---cut---
import { serveNode } from '@actor-web/runtime/node';
import { topology } from './topology.mts';

const coordinatorUrl = process.env.COORDINATOR_TRANSPORT_URL;
if (!coordinatorUrl) {
  throw new Error('Set COORDINATOR_TRANSPORT_URL to the coordinator transport URL.');
}

const worker = await serveNode(topology, {
  node: 'worker',
  peers: { coordinator: coordinatorUrl },
  connect: ['coordinator'],
});

try {
  const peer = worker.getPeerStatus(topology.nodes.coordinator.address);
  if (!peer.connected) throw new Error('The coordinator is not connected.');

  const board = await worker.system.lookup(topology.actors.taskBoard.address);
  if (!board) throw new Error('The coordinator task board is not available.');
  console.log(await board.ask({ type: 'READ_TITLE' }, 2_000)); // Task board
  await new Promise<void>((resolve) => {
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
  });
} finally {
  await worker.stop();
}
```

Run `node docs/site/coordinator.mts` first. In a second terminal, run
`COORDINATOR_TRANSPORT_URL=ws://127.0.0.1:4102 node docs/site/worker.mts` (use
the printed transport URL if different). The worker prints `Task board`.
These examples bind to loopback and do not configure authentication. Across
machines, supply a routable address and configure authentication for each edge.
See [Production operations](/operations/production).

## Two edges, two jobs

- **Transport** (`transport.listen`, `peers`, `connect`) — runtime-to-runtime
  actor messaging between nodes. A worker that only dials a peer does not need a
  listener. See [Transport](/concepts/transport).
- **Gateway** (`gateway.expose`) — the consumer edge a browser/UI connects to for
  projections and commands. See
  [Sources & the gateway](/concepts/sources-and-gateway).

They're independent: a node can have transport without a gateway (a pure worker)
or a gateway without peers (a single-node server).

## Authenticate each edge separately

- **Peer transport:** use `transport.auth.token` for the token a runtime offers
  and `transport.auth.verifyToken` for the policy it enforces. The two-process
  Logistics launchers use `ACTOR_WEB_RUNTIME_AUTH_TOKEN` as a shared token; it
  must be supplied to both peer processes when this demo enables it.
- **Consumer gateway:** configure `gateway.auth.verifyToken` on the host and
  `gateway.auth.token` on the client source. The Logistics server-process
  launcher accepts `ACTOR_WEB_GATEWAY_AUTH_TOKEN`, but the stock Logistics
  browser launcher is an unauthenticated loopback demo. The automated
  authenticated test uses a WebSocket observer, not hand-entered browser
  credentials. Keep peer credentials out of browser code.

The gateway does not authenticate REST routes. See
[Sources & the gateway](/concepts/sources-and-gateway#authentication-and-scope)
for request authorization and [Production operations](/operations/production)
for TLS and deployment policy.

## Operational notes

- Messages cross a wire — keep them **JSON-serializable**.
- Actor `send` is **at-most-once**; a resolved send does not confirm delivery.
  See [Transport delivery guarantees](/concepts/transport#delivery-guarantees).
- Put durable state in adapters/stores so a node restart doesn't lose it.
- Close the gateway sources or clients you own before stopping their server.
  Call `await node.stop()` when the process shuts down.
