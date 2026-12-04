# Actor-Web Runtime API

This reference describes the checkout. For npm version compatibility and
package entry points, start with the [public API map](site/api/index.md).

Actor-Web provides actor runtimes, topology descriptors, browser/client sources,
gateway projections, and runtime-to-runtime transports. The public API favors
typed messages, topology-owned actors, and hexagonal boundaries.

Read this guide in layers:

1. Define actor behavior with `defineBehavior(...)`.
2. Declare runtime ownership with `defineTopology(...)`.
3. Start actor-owning locations with `serveNode(...)` or
   `startNode(...)`.
4. Connect thin UIs and dashboards with `createReadModelClient(...)` or
   `createGatewayReadModelSource(...)`.
5. Add application ingress with `serveHttp(...)`.

Current guarantees:

- Actor behavior handlers return `{ context, reply, emit }`.
- Runtime-to-runtime transport uses the `MessageTransport` seam.
- Gateway is a client projection/control channel, not cluster transport.
- Built-in runtime transport is direct-peer and uses bounded wire retry and
  duplicate suppression; actor `send` remains best-effort.
- Runtime peers and gateway clients can be authenticated before stream/peer
  admission.
- Topology runners expose normalized runtime transport status with peer
  freshness and heartbeat-derived stale detection.
- Gateway projection streams detect sequence gaps and resync from a contiguous
  retained tail or fall back to the latest snapshot. Replay storage is in memory
  by default; a lower-level hub can restore the tail from an app-provided
  durable replay provider.
- Topology runners can use a runtime peer discovery provider instead of only
  static `peers` maps.
- Runtime transport telemetry, exporter plumbing, and the Node JSONL sink are
  available for transport observability.

## Runtime Locations

Actor-Web treats a distributed application as a topology of logical nodes. A
node can run in a backend process, browser worker, service worker, CLI process,
or another machine. Actors belong to nodes, and clients consume actor projections
through gateway sources.

Use these APIs by location:

| Location | Owns actors? | API |
| --- | --- | --- |
| Shared contract package | No runtime | `defineTopology(...)` |
| Backend/server process | Yes | `serveNode(...)` |
| Backend REST/application ingress | Uses served actors | `serveHttp(runtime)` |
| Browser UI / Ignite host | No ActorSystem by default | `createReadModelClient(...)` |
| Browser/WebWorker runtime location | Yes | `startNode(...)` |
| Browser-local worker or service-worker edge | Optional | `createMessagePortTransport(...)` passed to `startNode(...)` |
| Separate frontend/backend repos | Usually client-only | `createGatewayReadModelSource({ address, contractVersion, gateway })` |

There are two different network channels:

- **Gateway URL**: client projection/control channel for UI, Ignite Element,
  live command clients, and dashboards.
- **Transport URL**: runtime-to-runtime channel used by Actor-Web nodes that own
  actors and exchange actor messages.

Use a gateway source when a page or client wants to observe/control an actor. Use
`startNode(...)` or `serveNode(...)` when that process is an
Actor-Web runtime location that owns actors.

Recommended imports:

```ts
// Shared topology and actor behavior.
import { defineBehavior, defineFSM } from '@actor-web/runtime';
import { actor, defineTopology, node, supervisor, tool } from '@actor-web/runtime/topology';

// Browser/client projection and browser worker runtime hosting.
import {
  createGatewayCommandSource,
  createReadModelClient,
  createGatewayReadModelSource,
  startRuntime,
  startNode,
} from '@actor-web/runtime/browser';

// Node/server runtime hosting and HTTP ingress.
import { serveHttp, serveNode } from '@actor-web/runtime/node';
```

## Actor Behavior

### `defineBehavior()`

Use `defineBehavior` to define actor behavior. The normal handler context exposes
only the public capabilities needed for application code:

```ts
const shipmentBehavior = defineBehavior()
  .withContext({
    shipmentId: null,
    shipmentCount: 0,
    status: 'idle',
    destination: '',
    carrier: 'pending',
    eta: 'pending',
    routeNotes: 'pending route plan',
    timeline: [],
  })
  .onMessage(({ message, context }) => {
    if (message.type === 'GET_SHIPMENT_COUNT') {
      return { reply: context.shipmentCount };
    }
  })
  .build();
```

`.build()` is optional everywhere it appears in this document — topology
declarations and `system.spawn(...)` accept an un-built builder and build it
for you. Examples here call it explicitly only to show the complete chain.

Handler context:

- `message`: incoming actor message.
- `context`: current actor context when `.withContext(...)` or
  `.withMachine(...)` provides one.

These are the only fields on ordinary handlers. Use `.on({ TYPE: handler })`
for an exhaustive table of commands with inferred replies, or `.onMessage(fn)`
for a catch-all. An explicitly tool-enabled handler also receives `tools`.
There is no actor instance or `ask` callback. Use `{ reply }` to answer the
caller; hosts use `ref.ask(message)` outside the turn.

Handler result:

```ts
return {
  context: {
    ...context,
    status: 'route-assigned',
  },
  reply: { ok: true },
  emit: [{ type: 'ROUTE_ASSIGNED', shipmentId }],
};
```

- `context`: replaces this actor's state.
- `reply`: responds to `ask(...)`.
- `emit`: publishes facts/events to subscribers and gateway streams.

### `withFSM(...)` and `onTransition(...)`

Use `withFSM(...)` for a small synchronous constraint map. Side effects, tools,
emits, replies, and context updates stay in `onTransition(...)`.

`withFSM(...)` does not provide actor context by itself. If the actor needs
domain state, pair it with `withContext(...)` as shown below.

```ts
const shipmentFSM = defineFSM({
  initial: 'idle',
  states: {
    idle: {
      on: {
        CREATE_SHIPMENT: 'route-requested',
      },
    },
    'route-requested': {
      on: {
        ASSIGN_ROUTE: 'route-assigned',
      },
    },
    'route-assigned': {
      on: {
        MARK_DELIVERED: 'delivered',
      },
    },
    delivered: {},
  },
});

const behavior = defineBehavior()
  .withContext({
    shipmentId: null,
    shipmentCount: 0,
    status: 'idle',
    destination: '',
    carrier: 'pending',
    eta: 'pending',
    routeNotes: 'pending route plan',
    timeline: [],
  })
  .withFSM(shipmentFSM)
  .onTransition({
    CREATE_SHIPMENT: ({ context }) => ({
      context: {
        ...context,
        status: 'route-requested',
      },
      emit: [{ type: 'SHIPMENT_CREATED' }],
    }),
  })
  .build();
```

Invalid transitions are returned as error values for `ask(...)` instead of being
thrown by default.

The FSM is a constraint map, not an effect engine. Keep I/O, tool calls,
actor-to-actor messaging, emitted events, replies, and context updates in actor
handlers.

### `withMachine(...)`

Use `withMachine(...)` when you need XState features. Do not combine
`withMachine(...)` and `withFSM(...)` on the same actor.

```ts
import { createMachine } from 'xstate';

const workflowMachine = createMachine({
  context: {
    approved: false,
  },
  initial: 'pending',
  states: {
    pending: {
      on: {
        APPROVE: 'approved',
      },
    },
    approved: {},
  },
});

const behavior = defineBehavior()
  .withMachine(workflowMachine)
  .onTransition({
    APPROVE: ({ context }) => ({
      context: {
        ...context,
        approved: true,
      },
      emit: [{ type: 'WORKFLOW_APPROVED' }],
    }),
  })
  .build();
```

## Topology

### `defineTopology(...)`

Topology is the shared source of truth for nodes, actors, supervision metadata,
gateway exposure, and tool requirements.

```ts
import { actor, defineTopology, node, supervisor, tool } from '@actor-web/runtime/topology';

const shipmentBehavior = defineBehavior()
  .withContext({
    shipmentId: null,
    shipmentCount: 0,
    status: 'idle',
  })
  .onMessage(({ message, context }) => {
    if (message.type === 'CREATE_SHIPMENT') {
      return {
        context: {
          ...context,
          shipmentId: String(message.shipmentId),
          shipmentCount: context.shipmentCount + 1,
          status: 'route-requested',
        },
        emit: [{ type: 'SHIPMENT_CREATED' }],
      };
    }
  })
  .build();

const routingBehavior = defineBehavior()
  .withContext({
    carrier: 'pending',
    eta: 'pending',
    routeNotes: 'pending worker plan',
  })
  .onMessage(({ message, context }) => {
    if (message.type === 'PLAN_ROUTE') {
      return {
        context: {
          ...context,
          carrier: 'Northline Express',
          eta: '24h',
          routeNotes: `Route through ${String(message.destination)}`,
        },
        reply: {
          carrier: 'Northline Express',
          eta: '24h',
          routeNotes: `Route through ${String(message.destination)}`,
        },
        emit: [{ type: 'ROUTE_ASSIGNED' }],
      };
    }
  })
  .build();

export const logistics = defineTopology({
  contractVersion: '1.0.0',

  nodes: {
    browser: node('logistics-browser-host'),
    server: node('logistics-server-runtime'),
    worker: node('logistics-worker-runtime'),
  },

  tools: [tool('routing.plan')],

  actors: {
    shipment: actor({
      id: 'logistics-shipment',
      node: 'server',
      behavior: shipmentBehavior,
      gateway: true,
      supervision: {
        strategy: 'restart',
        maxRestarts: 3,
        withinMs: 60_000,
      },
    }),

    routing: actor({
      id: 'logistics-routing',
      node: 'worker',
      behavior: routingBehavior,
      tools: ['routing.plan'],
      gateway: true,
    }),
  },

  supervisors: {
    serverLogistics: supervisor({
      node: 'server',
      strategy: 'one-for-one',
      children: ['shipment'],
    }),
  },
});
```

Actor descriptors include an inferred address:

```ts
logistics.actors.shipment.address;
// actor://logistics-server-runtime/logistics-shipment
```

The `node` field declares ownership, not import location. For example,
`shipment` can be defined in a shared package, served by a backend process, and
projected into a browser UI without the browser owning the actor runtime.

### Supervision

Topology supervision has two levels:

- `actor(... { supervision })` declares the intended failure policy for one
  actor.
- `supervisor(...)` declares a process group on one node.

```ts
supervisors: {
  serverLogistics: supervisor({
    node: 'server',
    strategy: 'one-for-one',
    children: ['shipment'],
  }),
}
```

The topology builder requires the supervisor and its children to run on the
same node. `serveNode` and `startNode` register and enforce the groups owned by
their node. In-process `startRuntime` still enforces per-actor policies only.
See [Supervision & fault tolerance](site/concepts/supervision.md) for restart
strategies, restart budgets, and restrictions on parameterized children.

### Tools for effectful actors

Tools are topology ports. Declare them once, assign them to actors, and implement
them in the node runner that hosts those actors.

Tool access has three layers:

- Root `tools`: the topology-wide catalog and contract.
- Actor `tools`: the least-privilege allowlist for one actor.
- Runner `tools`: concrete implementations supplied by the hosting process.

Root tools do not automatically become available to every actor. Actor behavior
only receives tools explicitly assigned to that actor.

```ts
import type { ActorToolExecutor } from '@actor-web/runtime';

type ScanInput = { label: string; destination: string };
type ScanResult = { accepted: boolean; label: string };
type RouteResult = { carrier: string; eta: string; routeNotes: string };
type LogisticsTools = {
  'provider.scan.verify': ActorToolExecutor<ScanInput, ScanResult>;
  'route.plan': ActorToolExecutor<ScanInput, RouteResult>;
};

const scanShipmentBehavior = defineBehavior()
  .withContext({ status: 'idle', latestScan: null })
  .withTools<LogisticsTools>()
  .onMessage(async ({ message, context, tools }) => {
    if (message.type === 'SCAN_LABEL') {
      const scan = await tools.execute('provider.scan.verify', message);

      return {
        context: {
          ...context,
          latestScan: scan,
        },
        emit: [{ type: 'PROVIDER_SIGNAL_RECORDED' }],
      };
    }
  })
  .build();

const logistics = defineTopology({
  tools: [tool('provider.scan.verify'), tool('route.plan')],
  nodes: {
    server: node('logistics-server-runtime'),
  },
  actors: {
    shipment: actor({
      id: 'logistics-shipment',
      node: 'server',
      behavior: scanShipmentBehavior,
      tools: ['provider.scan.verify', 'route.plan'],
    }),
  },
});

const server = await serveNode(logistics, {
  node: 'server',
  tools: {
    'provider.scan.verify': async (input) => ({
      accepted: true,
      label: String(input.label),
    }),
    'route.plan': async (input) => ({
      carrier: 'Northline Express',
      eta: '24h',
      routeNotes: `Route through ${String(input.destination)}`,
    }),
  },
});
```

Actor behavior uses assigned tools from the handler context. The node runner
implements those tool ports at the process boundary. `withTools<TRegistry>()`
adds the typed `tools` field to the handler at runtime. It does not grant a
capability: a node may register tools the actor is not allowed to execute.

Use `createAgent({ spec, provider, grants, toolHandlers, limits })` from
`@actor-web/agent` for a bounded model assignment. The host registers the
provider as the loop's internal `llm` tool. Application tools are declared in
`spec.tools` and need both a grant and a handler; the model cannot request `llm`.

## Common Deployment Shapes

### Server-owned actor, thin browser UI

Use this when the server owns the actor lifecycle and the browser only needs
live state and commands.

```ts
// server.ts
const server = await serveNode(logistics, {
  node: 'server',
  gateway: {
    auth: {
      verifyToken: ({ token }) => token === process.env.ACTOR_WEB_GATEWAY_TOKEN,
    },
  },
});

// browser.ts
const client = createReadModelClient(logistics, {
  gateway: {
    url: 'ws://logistics.example.com/gateway',
    auth: {
      token: () => sessionStorage.getItem('actor-web-gateway-token') ?? undefined,
    },
  },
});

const shipmentSource = client.actors.shipment;
```

### Server runtime plus worker runtime

Use this when different runtime locations own different actors and communicate
through Actor-Web transport.

```ts
// server.ts
const server = await serveNode(logistics, {
  node: 'server',
  gateway: true,
  transport: {
    listen: true,
    auth: {
      token: () => process.env.ACTOR_WEB_NODE_TOKEN,
      verifyToken: ({ token }) => token === process.env.ACTOR_WEB_NODE_TOKEN,
    },
  },
});

// worker.ts
const worker = await startNode(logistics, {
  node: 'worker',
  peers: {
    server: 'ws://logistics.example.com/runtime-transport',
  },
  transport: {
    auth: {
      token: () => workerRuntimeToken,
    },
  },
});
```

`ws://logistics.example.com/runtime-transport` is the server node's transport
URL, not the gateway URL. Browser UI sources still use the gateway URL.

For deployments where peer URLs are not known at compile time, use a discovery
provider:

```ts
const discovery = createStaticRuntimePeerDiscoveryProvider([
  {
    nodeAddress: 'logistics-server-runtime',
    url: 'ws://logistics.example.com/runtime-transport',
  },
]);

await startNode(logistics, {
  node: 'worker',
  discovery,
});
```

### Browser-local service worker topology proof

Use `createMessagePortTransport(...)` when the host page and worker already
share a `MessagePort`. This is useful for browser-local demos, embedded worker
edges, or service worker proofs.

```ts
const channel = new MessageChannel();

const transport = createMessagePortTransport({
  nodeAddress: 'browser-host',
  peerAddress: 'service-worker-runtime',
  port: channel.port1,
});

await startNode(logistics, {
  node: 'serviceWorker',
  transport,
});
```

## Client Sources

Use `createReadModelClient(...)` as the default UI/client entrypoint
when a shared topology is available. It binds gateway configuration once and
exposes each actor as a projection-only source.

```ts
const client = createReadModelClient(logistics, {
  gateway: { url: 'ws://127.0.0.1:4100' },
  clientVersion: 'logistics-ui',
});

const shipmentSource = client.actors.shipment;
```

Actor-Web read-model sources provide:

- `snapshot()`
- `subscribe(listener)`
- `subscribeEvent(listener, options?)`
- `transportStatus()`
- `subscribeTransportStatus(listener)`
- `close()`

Topology actors expose the same source factory names everywhere:

| Factory | Use when | Ignite Element mapping |
| --- | --- | --- |
| `readModel(opts)` | the host only projects snapshots/events | pass as `igniteCore({ source })` |
| `source(opts)` | the host projects state and intentionally sends commands | pass as `igniteCore({ source })` |
| `commands(opts)` | the host sends commands without gateway snapshots, emitted events, or replay | pass as `source` only for command-only use |
| `session(opts)` | the host manages separate read and command handles with one `close()` | pass `session.readModel` for display or `session.commands` for command-only use |

`opts` is `GatewaySourceOptions`: `{ gateway: { url, scope?, auth? },
streamId?, createSocket?, clientVersion? }`. It is gateway/transport
configuration, not actor identity. The actor is selected by the topology path
(`logistics.actors.shipment`); `gateway.scope.params` carries product filters
such as tenant, document, shipment, or vehicle ids.

For Ignite Element `3.0.0-beta.19`, use `ignite-element/actor-web/web` when
a custom element should create and own its source. A display-only element
only needs a read model:

```ts
import { igniteCore } from 'ignite-element/actor-web/web';

const shipmentCard = igniteCore({
  source: () =>
    logistics.actors.shipment.readModel({
      gateway: { url: 'ws://127.0.0.1:4100' },
    }),

  states: ({ context, transport }) => ({
    shipmentId: context?.shipmentId,
    status: context?.status ?? 'pending',
    syncState: transport.state,
  }),
});
```

When an Ignite host needs both live projection state and command/control for
the same actor, pass the command-capable Actor-Web source as Ignite's single
`source`. `commands(...)` is an Actor-Web source factory, not a second Ignite
config key. The split remains visible in the source factory choice, without
manual generics:

```ts
const shipmentCard = igniteCore({
  source: () =>
    logistics.actors.shipment.source({
      gateway: { url: 'ws://127.0.0.1:4100' },
    }),

  commands: ({ source: actor }) => ({
    reset: () => actor.send({ type: 'RESET_SHIPMENT' }),
  }),
});
```

Generic browser clients that do not use Ignite can still compose a read-model
client and command-capable source explicitly when that is the product shape.

The `/web` adapter closes factory-created Actor-Web handles on element detach.
Use `ignite-element/actor-web` to pass an existing (borrowed) source to a web
host or to a DOM-free runtime. Ignite releases its own subscriptions; the
application calls `source.close()` separately.

For single-process proofs, use `startRuntime(...)` instead of
hand-starting every topology node and manually adapting ActorRefs. It starts the
selected topology nodes over an in-memory transport network and exposes each
actor under `runtime.actors`, including its Ignite-friendly source factories:

```ts
const runtime = await startRuntime(logistics, { nodes: ['server', 'worker'] });

const shipmentDashboard = igniteCore({
  source: () => runtime.actors.shipment.readModel(),
  states: ({ context }) => ({ status: context.status }),
});
```

With the same `/web` import, call `.readModel()` inside the per-mount
factory, or `.source()` if the dashboard also sends commands. For headless
execution pass `runtime.actors.shipment.source()` as a handle to the base
`ignite-element/actor-web` entry point instead.
`source.close()` closes that source's subscriptions; `runtime.stop()` closes
every source the runtime opened and then stops all started Actor-Web nodes.
App-owned runtimes should call `runtime.stop()` during teardown. See the
[headless runtime guide](./site/guides/agent-runtime.md) for command results
and projection/event subscriptions.

Outside Ignite, use an explicit command helper when the host owns
command/control without a projection stream:

```ts
const shipmentCommands = logistics.actors.shipment.commands({
  gateway: { url: 'ws://127.0.0.1:4100' },
});

await shipmentCommands.send({
  type: 'CREATE_SHIPMENT',
  shipmentId: 'shipment-1001',
  destination: 'Chicago warehouse',
});
```

Generic command-capable clients can still use `createClient(...)`:

```ts
const legacyClient = createClient(logistics, {
  gateway: { url: 'ws://127.0.0.1:4100' },
});

await legacyClient.actors.shipment.send({
  type: 'CREATE_SHIPMENT',
  shipmentId: 'shipment-1001',
  destination: 'Chicago warehouse',
});
```

### `createGatewayReadModelSource(...)`

Use `createGatewayReadModelSource` for explicit or generated-client paths.
Prefer the single-object shape. This creates a gateway-backed read-model source
for a client; it does not start an Actor-Web runtime node. Read-model sources
always keep the full projection subscription so `snapshot()`,
`subscribe(listener)`, and `subscribeEvent(...)` remain available.

```ts
const shipmentSource = createGatewayReadModelSource({
  actor: logistics.actors.shipment,
  gateway: { url: 'ws://127.0.0.1:4100' },
});
```

The topology descriptor convenience is equivalent and useful when the topology
is already in scope:

```ts
const shipmentSource = logistics.actors.shipment.readModel({
  gateway: { url: 'ws://127.0.0.1:4100' },
});
```

Separate repos can use address metadata instead of the shared TypeScript
topology:

```ts
const shipmentSource = createGatewayReadModelSource({
  address: 'actor://logistics-server-runtime/logistics-shipment',
  contractVersion: '1.0.0',
  gateway: {
    url: 'ws://127.0.0.1:4100',
    scope: {
      params: { tenantId: 'tenant-a' },
    },
  },
});
```

Use `createGatewayCommandSource(...)` or `topology.actors.name.commands(...)`
only when the host intentionally owns command/control for that actor without a
projection stream. These helpers opt into the gateway's command-only subscribe
mode: they still go through gateway auth and scope resolution, but they wait for
the first post-subscribe status instead of an initial snapshot and they do not
request snapshot/event/transition replay.

```ts
const shipmentCommands = createGatewayCommandSource({
  address: 'actor://logistics-server-runtime/logistics-shipment',
  contractVersion: '1.0.0',
  gateway: { url: 'ws://127.0.0.1:4100' },
});

await shipmentCommands.send({
  type: 'CREATE_SHIPMENT',
  shipmentId: 'shipment-1001',
  destination: 'Chicago warehouse',
});
```

### `createReadModelClient(topology, options)`

This is the normal browser/UI entrypoint when the UI does not own an
ActorSystem. Use direct `createGatewayReadModelSource(...)` only when you need
one source without constructing a full topology client, or when a generated
client only has address metadata.

## Node And Worker Runners

### `serveNode(topology, options)`

Starts one topology node in a Node/server environment. Use this in the process
that owns one or more topology actors.

```ts
const server = await serveNode(logistics, {
  node: 'server',
  gateway: true,
  transport: true,
  tools: {
    'routing.plan': async (input) => ({
      carrier: 'Northline Express',
      eta: '24h',
      routeNotes: `Route through ${String(input.destination)}`,
    }),
  },
});

console.log(server.getGatewayUrl());
console.log(server.getTransportUrl());
```

`gateway: true` exposes topology actors that declare `gateway: true`.
`transport: true` opens the runtime-to-runtime WebSocket listener. Use object
options only when deployment details need explicit ports, hosts, heartbeat
settings, peer resolution, or auth.

Topology runners expose runtime transport status without requiring applications
to inspect transport internals:

```ts
const transport = server.getTransportStatus();
const worker = server.getPeerStatus('logistics-worker-runtime');

if (!worker.connected || !worker.fresh) {
  console.warn(worker.staleReason ?? worker.rejectedReason ?? 'worker unavailable');
}
```

`RuntimePeerStatus` includes `nodeAddress`, `state`, `connected`, `fresh`,
`lastSeenAt`, `disconnectedAt`, `rejectedReason`, `staleAfterMs`, and
`staleReason`. `RuntimeTransportStatus` includes normalized `connectedNodes`,
all known `peers`, and optional `startedAt` / `stoppedAt` timestamps.

When `transport: true` or `transport: { listen: true }` is used,
`serveNode(...)` and `startNode(...)` let the WebSocket
transport heartbeat defaults apply: 15 seconds interval and 30 seconds timeout.
Set `heartbeatIntervalMs: 0` explicitly to opt out for tests or custom
deployment constraints.

`serveNode` deliberately does not own REST routes, provider callbacks,
persistence, or business ingress. Those are application adapters around the
served node. It can enforce gateway and runtime-peer auth because those are
transport admission concerns.

### Auth Hooks

Auth is optional by default so local examples and tests can run without secrets.
When configured, runtime peers are verified during the WebSocket handshake before
peer registration, and gateway clients are verified during `hello` before any
stream can subscribe, send, or ask.

```ts
const server = await serveNode(logistics, {
  node: 'server',
  gateway: {
    auth: {
      verifyToken: ({ token }) => token === process.env.ACTOR_WEB_GATEWAY_TOKEN,
    },
  },
  transport: {
    listen: true,
    auth: {
      token: () => process.env.ACTOR_WEB_NODE_TOKEN,
      verifyToken: ({ token }) => token === process.env.ACTOR_WEB_NODE_TOKEN,
    },
  },
});

const client = createReadModelClient(logistics, {
  gateway: {
    url: server.getGatewayUrl() ?? '',
    auth: {
      token: () => browserSessionToken,
    },
  },
});
```

Auth payloads are intentionally small: `{ scheme, token, metadata }`. Do not put
secrets in metadata. Actor-Web emits auth accept/reject telemetry without echoing
token values; TLS, certificate management, OAuth, and secret rotation remain
deployment/application concerns.

### Runtime Peer Discovery

Discovery is a separate runtime port. It tells topology runners where runtime
peers can be reached; it does not replace `MessageTransport`, gateway sources,
or HTTP ingress.

```ts
const discovery = createInMemoryRuntimePeerDiscoveryProvider();

const server = await serveNode(logistics, {
  node: 'server',
  transport: true,
  discovery,
});

await startNode(logistics, {
  node: 'worker',
  discovery,
});
```

`serveNode(...)` registers its listening transport URL when one exists
and unregisters on stop. Both `serveNode(...)` and
`startNode(...)` read discovery snapshots at startup and subscribe to
peer availability changes.

The public provider shape is intentionally small:

```ts
interface RuntimePeerDiscoveryProvider {
  getPeers(): readonly RuntimePeerDiscoveryRecord[] | Promise<readonly RuntimePeerDiscoveryRecord[]>;
  subscribe?(listener: (event: RuntimePeerDiscoveryEvent) => void): () => void;
  registerSelf?(peer: RuntimePeerDiscoveryRecord): void | Promise<void>;
  unregisterSelf?(nodeAddress: string): void | Promise<void>;
}
```

When a deployment system gives you endpoint parts instead of a final URL, use
`createRuntimePeerDiscoveryRecord(...)` to normalize provider-managed host/port
input into the same `RuntimePeerDiscoveryRecord` shape the runtime already
consumes:

```ts
const peer = createRuntimePeerDiscoveryRecord({
  nodeAddress: 'worker-node',
  protocol: 'wss',
  host: 'worker.internal',
  port: 443,
  path: '/runtime',
  metadata: {
    zone: 'use1',
    role: 'worker',
  },
});
```

The helper is provider-neutral and deterministic. It is for endpoint mapping,
not secret distribution. Keep auth secrets in `token` factories and
`verifyToken` callbacks, not in discovery metadata. Secret-like discovery
metadata keys are dropped before they become runtime peer records. Secret-like
query parameter keys are also dropped from both endpoint-part input and raw
`url` input. Raw URLs must use `ws:` or `wss:` and must not include embedded
username/password credentials. The helper does not inspect values for
benign-looking keys, so secrets must stay in auth providers rather than
discovery inputs. The same public boundary is enforced when records are passed
directly to static or in-memory discovery providers.

Use `createStaticRuntimePeerDiscoveryProvider(...)` for static deployment
metadata and generated config. Use `createInMemoryRuntimePeerDiscoveryProvider`
for tests, examples, and local multi-process demos. Production adapters can map
the same port to Kubernetes, service discovery, a config service, or a broker
later without changing actor behavior.

### `serveHttp(runtime)`

Use the HTTP builder for explicit REST/application ports. HTTP routes are
application adapters around a served node; they are not actor transport and they
do not replace actor messages inside the runtime.

```ts
const http = await serveHttp(server)
  .for(logistics.actors.shipment)
  .post('/shipments', async (request, response, context) => {
    const shipmentId = `shipment-${Date.now()}`;

    await context.actor.send({
      type: 'CREATE_SHIPMENT',
      shipmentId,
      destination: String(request.body.destination),
    });

    return response.accepted({ shipmentId });
  })
  .listen({ host: '127.0.0.1', port: 4100 });
```

### `startNode(topology, options)`

Starts one topology node in a browser/WebWorker-compatible environment. Use this
only when that worker/process owns actors from the topology.

```ts
const worker = await startNode(logistics, {
  node: 'worker',
  peers: {
    server: 'ws://127.0.0.1:4102',
  },
  transport: {
    heartbeatIntervalMs: 5000,
    heartbeatTimeoutMs: 15000,
  },
  tools: {
    'routing.plan': async (input) => ({
      carrier: 'Northline Express',
      eta: '24h',
      routeNotes: `Route through ${String(input.destination)}`,
    }),
  },
});
```

Browser nodes only open outbound WebSocket connections. They do not listen for
runtime peers.

### `startRuntime(topology, options?)`

Starts a whole topology, or an explicit subset of nodes, inside one process with
an in-memory transport network. Use it for demos, product proofs, and local
Ignite validation where the app owns runtime startup and teardown.

```ts
const runtime = await startRuntime(logistics);

const shipment = runtime.actors.shipment;
const shipmentProjection = shipment.readModel();

await shipment.send({
  type: 'CREATE_SHIPMENT',
  shipmentId: 'shipment-1001',
});

await runtime.stop();
```

The returned runtime exposes:

- `runtime.actors.actorKey.send(message)` / `.ask(message)` for a fixed actor.
- `runtime.actors.actorFamily.instance(params)` to select a concrete actor before messaging it.
- `runtime.actors.actorKey.readModel()` for read-only UI, or `.commands()` /
  `.session()` when an integration needs a closable source.
- `runtime.nodes` for node handles and focused test flushing.
- `runtime.stop()` for shutdown.

Use the keyed handle for application messages and sources. For node-level
integrations that need a fixed actor's full ref, use the owning node's `actors`
map: `node.actors.shipment.require()`.

## Gateway

Gateway is the thin-host projection/control channel. It is used by browser UIs,
Ignite Element sources, dashboards, and other clients that need live actor
snapshots or command routing without becoming runtime peers. HTTP/REST ingress
is a separate application adapter built with `serveHttp(...)`.

Gateway is not runtime transport. Runtime-to-runtime ownership still flows
through `MessageTransport`.

Normal applications do not construct gateway hubs directly. Use:

- `serveNode(logistics, { gateway: true })` on the runtime owner.
- `createReadModelClient(logistics, { gateway: { url } })` in the UI/client.
- `createGatewayReadModelSource({ address, contractVersion, gateway })` for generated
  or separate-repo clients.

Scope descriptors:

```ts
{
  kind: 'shipment',
  params: { tenantId: 'tenant-a', shipmentId: 'shipment-1001' }
}
```

For normal topology actors, `kind` defaults to the topology actor key.
`params` exist for advanced routed projections such as tenant, document,
inspection, or shipment-specific scopes.

Example: a fleet app can expose one `vehicleInspections` actor while allowing a
dashboard to subscribe to only one vehicle's projection:

```ts
const inspections = fleet.actors.vehicleInspections.readModel({
  gateway: {
    url: 'wss://fleet.example.com/gateway',
    scope: {
      params: {
        fleetId: host.getAttribute('fleet-id') ?? 'default',
        vehicleId: host.getAttribute('vehicle-id') ?? 'all',
      },
    },
  },
});
```

Use explicit `kind` only when the gateway intentionally exposes a public scope
that is different from the topology actor key, such as a read-model projection
or a compatibility alias for a generated client.

Gateway replay/resync:

- Each gateway stream is ordered by `sequence`.
- Gateway-backed sources detect missing sequence numbers, mark transport status
  as `degraded`, and request `resync` from the first missing sequence.
- The served gateway keeps a bounded replay tail for snapshots, events, and
  transition frames.
- By default that replay tail is in-memory only. `createRuntimeGatewayHub()`
  also accepts an optional `replayStorage` provider that can load/store the
  bounded tail by `replaySessionId` plus an internal scoped storage stream key
  derived from the visible `streamId` and subscription `scope`.
- Authenticated resume uses owner-bound replay session ids as an intentional
  storage-key rotation. The gateway does not dual-read legacy plain
  `lastConnectionId` storage keys because that would weaken the owner binding
  that prevents cross-client replay reuse.
- Replay storage load/store failures stay non-fatal. Use
  `onReplayStorageError` if you need an operator hook for degraded durable
  recovery; those events still report the visible client `streamId`.
- For full streams, if the retained frames begin at the requested sequence and
  are contiguous, the gateway replays them. Otherwise it sends the latest
  snapshot and resumes live status/events.
- Rolling forward to owner-bound replay keys and then rolling back to older
  binaries can lose replay continuity for existing sessions. Preserve continuity
  only by planning a separate replay-storage migration or storage-contract task;
  this gateway API does not provide a compatibility dual-read path.

This is projection recovery, not event sourcing, exactly-once delivery, or
cluster transport. The optional provider only hardens the gateway-owned replay
tail. It stores observed frames, not events emitted while the stream was
detached. Snapshot recovery does not reconstruct those missed events.

## Runtime Transport

### Cluster membership and directory readiness

Transport membership and remote actor-directory readiness are separate runtime
facts. A peer enters `ClusterState.nodes` when ActorSystem admits its live
transport connection. ActorSystem then synchronizes the peer's exported actor
addresses before publishing that peer as directory-ready.

Read the current state through `system.getClusterState()` or the `clusterState`
field returned by `system.getSystemStats()`:

```ts
import type { ClusterState, DirectoryReadinessFact } from '@actor-web/runtime';

const cluster: ClusterState = system.getClusterState();
const readiness: readonly DirectoryReadinessFact[] | undefined =
  cluster.directoryReadiness;
```

`DirectoryReadinessFact` is a per-peer discriminated union:

- `syncing`: the current peer incarnation's directory request is in flight;
- `ready`: ActorSystem accepted the current incarnation's directory snapshot;
- `degraded`: synchronization failed, with a serializable
  `directory_sync_failed` code and message.

Each fact includes `nodeAddress` and includes `nodeId` and `incarnation` when
the transport supplies peer identity telemetry. Actor-Web returns defensive
snapshots, so mutating a returned nodes array, readiness array, or failure
object cannot alter runtime state.

Compatibility semantics are explicit:

- `directoryReadiness === undefined` means the `ClusterState` producer does
  not support readiness reporting;
- `directoryReadiness: []` means the producer supports it and has no remote
  peers;
- Actor-Web's `ActorSystemImpl` always supplies the collection.

Automatic transport connection, explicit `join()`, and a connected-peer
`lookup()` miss share one deduplicated readiness attempt. `join()` remains
pending until that attempt succeeds. A failed attempt leaves a `degraded` fact
but is evicted so a later join or lookup can retry. A new same-address peer
incarnation supersedes the old attempt; late old responses cannot install
directory entries or overwrite the replacement's status. Disconnect removes
the peer's readiness fact and remote directory entries.

Membership `up` is therefore a transport-liveness fact, not a guarantee that
remote actor names already resolve. This preserves Actor-Web's scoped location
transparency: local and remote actors use the same `ActorRef` APIs, while
latency and failure remain observable. Ordinary `send()` remains at-most-once;
Actor-Web does not buffer or retry application messages while directory sync is
pending.

`DirectoryReadinessFact` is exported from both `@actor-web/runtime` and
`@actor-web/runtime/browser`. It is ActorSystem lifecycle observability, not a
new actor behavior, topology, transport, or delivery primitive. See
[Actor-Web Directory Readiness](./actor-web-directory-readiness-design.md) for
the architecture and non-goals.

### `MessageTransport`

`MessageTransport` is the distributed runtime seam:

```ts
interface MessageTransport {
  send(destination: string, message: ActorMessage): Promise<void>;
  subscribe(listener: (event: { source: string; message: ActorMessage }) => void): () => void;
  connect(address: string): Promise<void>;
  disconnect(address: string): Promise<void>;
  getConnectedNodes(): string[];
  isConnected(address: string): boolean;
}
```

## Built-In Runtime Transport

Application code should start runtime peers through topology runners instead of
creating concrete WebSocket adapters directly:

```ts
const server = await serveNode(logistics, {
  node: 'server',
  transport: true,
});

const worker = await startNode(logistics, {
  node: 'worker',
  peers: {
    server: server.getTransportUrl() ?? '',
  },
});
```

The direct WebSocket adapters are internal implementation details of those
runners. Public app code should treat `MessageTransport` as the seam and use
runner options for host, port, peers, heartbeat settings, telemetry, and
explicit custom transport injection when needed.

Do not use a runtime transport URL for `createReadModelClient(...)`,
`createGatewayReadModelSource(...)`, or `createGatewayCommandSource(...)`;
sources connect to the gateway URL. Do not use a
gateway URL for `startNode(...)` peers; runtime peers connect to
transport URLs.

## MessagePort Transport

`createMessagePortTransport(options)` adapts an existing `MessagePort` into the
`MessageTransport` seam. It is exported from `@actor-web/runtime/browser`.

```ts
const channel = new MessageChannel();
worker.postMessage({ type: 'bind-runtime-port' }, [channel.port2]);

const transport = createMessagePortTransport({
  nodeAddress: 'browser-host',
  peerAddress: 'service-worker-runtime',
  port: channel.port1,
});

await transport.connect();
```

Use this for browser-local topology proofs and embedded runtime edges such as
page-to-worker, iframe-to-host, or page-to-service-worker links. The app shell
owns creating and transferring the port.

## BroadcastChannel Transport

`createBroadcastChannelMessageTransport(options)` adapts the browser
`BroadcastChannel` API into the `MessageTransport` seam. It is exported from
`@actor-web/runtime/browser`.

Use this for same-origin browser contexts that can share a named channel, such
as tabs, workers, and embedded browser runtime hosts. BroadcastChannel is a
browser-local bus, so the adapter validates runtime handshakes and negotiated
node identity before delivering peer payloads to the transport core.

## WebRTC Transport

`createWebRtcMessageTransport(options)` adapts browser `RTCDataChannel`
connections into the `MessageTransport` seam. It is exported from
`@actor-web/runtime/browser`.

```ts
const transport = createWebRtcMessageTransport({
  nodeAddress: 'browser-a',
  bootstrap: {
    openDataChannel: ({ remoteAddress }) =>
      signaling.openDataChannel(remoteAddress),
    listen: (listener) => signaling.listenForDataChannels(listener),
  },
});

await transport.start();
await transport.connect('browser-b');
```

The `bootstrap` port is intentionally narrow: it opens outgoing data channels
and listens for incoming data channels. Discovery, SDP/ICE signaling,
permissions, and mesh route selection stay outside the adapter. The adapter
runs Actor-Web's runtime handshake over the data channel, then delegates
ack/retry, duplicate suppression, heartbeat frames, stats, and telemetry to the
shared transport core.

## Runtime Transport Contract

The runtime transport contract exports:

- `RuntimeNodeIdentity`
- `RuntimeTransportFrame`
- `RuntimeTransportAckFrame`
- `RuntimeTransportHandshake`
- `RuntimeTransportHeartbeatFrame`
- `createRuntimeTransportMessageId(...)`
- `RUNTIME_TRANSPORT_PROTOCOL_VERSION`
- `DEFAULT_RUNTIME_TRANSPORT_MAX_FRAME_BYTES`
- `createRuntimeTransportStreamHost(...)`
- validation helpers for identity, handshake, runtime frames, ack frames, and
  heartbeat frames
- `measureRuntimeTransportFrameBytes(...)`,
  `normalizeRuntimeTransportMaxFrameBytes(...)`, and
  `validateRuntimeTransportFramePayloadSize(...)`

Runtime transport frames include a `messageId`. Built-in WebSocket,
BroadcastChannel, and WebRTC transports keep a bounded per-peer idempotency
cache and drop duplicate frame IDs before runtime subscriber delivery.

When a transport is configured with `idempotencyProvider`, the transport also
issues an atomic claim keyed by the stable local/peer node identity context plus
the frame `messageId`. This is opt-in and additive:

- default in-memory duplicate suppression remains unchanged;
- provider-backed duplicate detection can survive runtime restarts;
- provider duplicates are acked and dropped;
- provider claim failures are surfaced through stats/telemetry and the frame is
  not treated as accepted.

Node and browser WebSocket transports also exchange `runtime.transport.ack`
frames for valid runtime frames. Bounded retry covers `__runtime.*` frames,
including `__runtime.remote.send` and `__runtime.topology.event`. These ACKs
confirm receipt at the transport, not a mailbox enqueue or handler completion.
User actor `send` retains at-most-once semantics, not guaranteed delivery.

Both WebSocket transports keep a bounded per-peer outbound queue. The default
limit is `1024` queued data frames. When the queue is full,
`MessageTransport.send(...)` rejects and the transport emits backpressure
telemetry. The runtime can log and dead-letter remote delivery failures without
rejecting actor `send(...)`. Ack and heartbeat control frames stay minimal and
direct.

Both WebSocket transports also enforce a max serialized runtime-frame size before
enqueueing. The default is `DEFAULT_RUNTIME_TRANSPORT_MAX_FRAME_BYTES` (`1 MiB`)
and can be overridden with `maxFrameBytes` on the Node or browser WebSocket
transport options. Oversized sends reject with `payload_too_large`, emit
`frame.dropped` telemetry with `frameBytes` and `maxFrameBytes`, and do not
consume the peer sequence or hit the wire.

`createRuntimeTransportStreamHost(...)` adds a credit-based stream protocol over
the existing `MessageTransport`. It is intended for incremental agent and tool
output such as LLM tokens, progress facts, and stdout-like text chunks. Stream
messages are ordinary `__runtime.stream.*` runtime control frames, so existing
ordering, max-frame validation, runtime-frame ack/retry, and
transport queue backpressure still apply. A sender can write only while it has
receiver credit; the receiver grants more credit after each chunk handler
settles.

```ts
const outputStreams = createRuntimeTransportStreamHost({
  transport,
  nodeAddress: 'worker',
  initialCredit: 1,
});

outputStreams.subscribe((stream) => ({
  async onChunk(chunk) {
    await appendAgentOutput(stream.streamId, chunk.payload);
  },
}));

const stream = await outputStreams.open('coordinator', {
  metadata: { kind: 'agent-output' },
});

await stream.write({ token: 'Planning' });
await stream.write({ token: ' complete.' });
await stream.close();
```

Large prompts, model outputs, context packs, and binary/blob payloads should
still be externalized into a durable artifact store and sent as stable
references when they do not fit the configured frame limit.

Runtime transport rejection covers:

- missing node identity
- same-node connections
- incompatible protocol versions
- malformed frame envelopes
- oversized runtime frames

## Telemetry And Stats

Runtime-native telemetry is available without adding OpenTelemetry:

- `RuntimeTransportTelemetryEvent`
- `RuntimeTransportStats`
- `RuntimeTransportPeerStats`
- `RuntimeTransportTelemetryObserver`
- `createRuntimeTransportTelemetryExporter(...)`
- `createInMemoryRuntimeTransportTelemetrySink(...)`

Telemetry/stats cover connection state, handshake accept/reject, malformed
frames, reconnect/disconnect count, heartbeat timeout, frame send/receive count,
ack received count, retry count, retry exhaustion, duplicate drops, idempotency
cache evictions, idempotency provider claim/duplicate/error counters, outbound
queue depth, backpressure drops, validation drops, sequence gaps, and last-seen
timestamps.

`getRuntimeTransportStatus(...)` and `getRuntimePeerStatus(...)` also expose an
additive `idempotency` view with:

- cache window size,
- provider enabled/disabled state,
- provider claim, duplicate, and error counters,
- last provider error timestamp/message when applicable.

Use the exporter when transport events need to outlive an individual transport
instance:

```ts
import {
  createRuntimeTransportTelemetryExporter,
  createRuntimeTransportTelemetryJsonlFileSink,
  serveNode,
} from '@actor-web/runtime/node';

const telemetry = createRuntimeTransportTelemetryExporter({
  sink: createRuntimeTransportTelemetryJsonlFileSink('./runtime-telemetry.jsonl'),
});

const server = await serveNode(logistics, {
  node: 'server',
  transport: {
    listen: true,
    telemetry: telemetry.observe,
  },
  gateway: true,
});

// During shutdown:
await server.stop();
await telemetry.close();
```

The JSONL sink is Node-only. Browser and shared runtime code can use the
in-memory sink or provide a custom sink that forwards events to the host
application.

For deployment, rollback, secret rotation, stale-peer, replay-recovery,
duplicate-drop, and backpressure incident procedures for the current direct
WebSocket transport path, see
[operations/actor-web-production-operations.md](operations/actor-web-production-operations.md).

## Package Boundaries

- `@actor-web/runtime`: universal actor behavior, actor system,
  `MessageTransport`, runtime contracts, telemetry types, and low-level shared
  types.
- `@actor-web/runtime/topology`: browser-safe topology descriptor helpers.
- `@actor-web/runtime/browser`: browser-safe Actor-Web client/source,
  MessagePort and BroadcastChannel transports, and browser worker runtime
  hosting.
- `@actor-web/runtime/node`: Node/server topology runner and HTTP ingress
  adapter.
- `@actor-web/runtime/source`: platform-neutral source contracts and adapters
  for an existing actor ref.
- `@actor-web/runtime/event-sourcing`: event-store factories and contracts.
- `@actor-web/runtime/definition`: checkout-only validation for a limited
  XState v5 JSON profile; does not execute a machine.

Node-only APIs are not exported from the browser entrypoint.
