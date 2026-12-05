# Ignite-Element Host Bridge Example

The `examples/ignite-headless-host/` example is now the Actor-Web Logistics
Control Tower. It keeps the same path for continuity, but the visible domain is
shipment tracking rather than checkout. It uses the published Ignite Element
`3.0.0-beta.19` and requires Node.js 22+ for workspace tooling.

The example demonstrates four boundaries:

- **REST ingress:** browser or API clients submit shipments through
  `POST /shipments`.
- **Runtime gateway:** the thin Ignite host receives live snapshots, events,
  status, and replies from more than one actor source. The demo gateway is
  WebSocket-backed, but gateway means the client projection/control edge.
- **Actor-Web transport:** the server runtime asks a WebWorker-owned routing
  actor for carrier and ETA planning over WebSocket `MessageTransport`.
- **Service worker topology proof:** browser host and service worker runtime
  still communicate through the example-local MessagePort transport.

Runnable prove-out: `examples/ignite-headless-host/`

For the full browser demo, use the dedicated launcher:

```sh
pnpm examples:logistics
```

This launcher is an unauthenticated loopback demo. See the
[browser verification steps](https://0xjcf.github.io/actor-web/guides/ignite-element#try-the-logistics-browser-demo)
for creating a shipment and recovering a fresh projection after a disconnect.

The launcher starts the logistics backend and Vite in one process, then injects
all three runtime URLs:

- `VITE_ACTOR_WEB_REST_URL`: REST command ingress for the Create button.
- `VITE_ACTOR_WEB_GATEWAY_URL`: runtime gateway endpoint for live snapshots,
  events, status, and actor commands.
- `VITE_ACTOR_WEB_TRANSPORT_URL`: Actor-Web runtime transport listener used by
  the browser WebWorker routing runtime.

When only `VITE_ACTOR_WEB_GATEWAY_URL` is configured, the UI still works through
gateway commands, but Create will not produce a REST network request. When
`VITE_ACTOR_WEB_TRANSPORT_URL` is missing, the shipment actor will stay at
`route-requested` with pending carrier/ETA because no worker runtime peer is
connected.

Without a gateway URL the static page shows launcher instructions rather than
opening a connection. The launcher also prints a Provider HQ URL. To drive the
lifecycle manually:

```sh
LIFECYCLE_MODE=manual pnpm examples:logistics
```

Open the Provider HQ console to switch between live simulation and manual
provider control. In manual mode, the console displays the live provider
queue, lets the operator pick the active shipment, and sends label scan, truck
pack, outbound scan, delivery confirmation, or return exception signals. The
server runtime applies those updates to the shipment actor, and the control
tower receives fresh snapshots/events over the gateway WebSocket.

## Runtime Owners

- Browser host: Ignite custom element, projection and command client, not a
  runtime peer.
- Server runtime: owns
  `actor://logistics-server-runtime/logistics-shipment`.
- WebWorker runtime: owns
  `actor://logistics-worker-runtime/logistics-routing`.
- Remote Provider HQ: external-system simulation that reports label, truck, and
  delivery/return scan signals back to the server runtime.
- Service worker runtime: browser-local fallback/topology proof.

## Example File Topology

The example is organized around a hexagonal boundary:

- Domain contract: `logistics-contract.ts` defines shipment commands, events,
  context, actor addresses, and runtime owners.
- Domain/application actors: `logistics-shipment-behavior.ts` owns shipment
  lifecycle decisions, while `logistics-routing-behavior.ts` owns worker route
  planning.
- Domain helpers: `logistics-provider.ts` derives deterministic provider
  facilities, loads, notes, and provider signal effects.
- Provider actors/model: `logistics-provider-hq.ts` tracks provider queue data,
  `logistics-provider-hq-behavior.ts` exposes the Provider HQ actor behavior,
  and `provider-console.tsx` renders the external Provider HQ console.
- Projection helpers: `logistics-snapshots.ts` and `logistics-view-model.ts`
  keep gateway snapshots and UI route labeling out of actor behavior.
- Ports/adapters: `server-runtime-gateway.ts`, `browser-transport.ts`,
  `worker-runtime.ts`, and `worker-websocket-runtime.ts` adapt REST, WebSocket
  gateway, MessagePort, service worker, and Actor-Web transport edges.
- Ignite hosts: `ignite-headless-host-element.tsx` and `provider-console.tsx`
  render and command the actors without owning runtime state.

The example uses the runtime topology/source DX directly. Runtime edges are
created from topology actor descriptors, not from hand-written actor addresses.
The Control Tower reads the server-owned shipment projection and can submit
commands. Its `logisticsClient.actors.shipment` handle is a unified read/write
source. The equivalent topology factory is:

```ts
const source = logistics.actors.shipment.source({
  gateway: { url: gatewayUrl },
});
```

In the full server + worker mode, the same runtime gateway also exposes the
worker-owned routing actor so the UI can show its projection separately from
the shipment projection. The source helper defaults to the descriptor's scope;
in this example, `gateway: true` uses the topology actor keys `shipment` and
`routing` as the public gateway scopes. Explicit `scope` is only needed for
overrides, parameterized subscriptions, or address-based/generated clients:

```ts
const routingSource = logistics.actors.routing.readModel({
  gateway: { url: gatewayUrl },
});
```

When a component requests a scoped projection, pass dynamic values in
`gateway.scope.params` and let `kind` default from the topology actor unless the
gateway intentionally exposes a different public scope. This example assumes
a server resolver that validates the requested fleet against the authenticated
identity and applies the filter. The built-in resolver does neither:

```ts
const vehicleInspectionsSource = fleet.actors.vehicleInspections.readModel({
  gateway: {
    url: gatewayUrl,
    scope: {
      params: { fleetId, vehicleId },
    },
  },
});
```

The Control Tower registers its elements with `ignite-element/actor-web/web`.
The routing and Provider HQ display elements open their own `.readModel()`
handles on mount. The runtime status panel owns its `/runtime/status` poller.
Ignite calls each owned handle's `close()` on detach. The main element wraps
the app-owned shipment handle. Mounted panels share one event log, but each
pages locally without sending an actor command. Detaching the last panel stops
event collection without closing the gateway; remounting reads its current
shipment snapshot. Leaving the page closes the client and workers unless the
browser is retaining it in the back/forward cache. The separate
provider console borrows its app-owned handle via `ignite-element/actor-web`.

The workspace Vite config uses `@ignite-element/jsx-plugin/vite` to transform
the elements' JSX styles. For headless Node callers, use the base
`ignite-element/actor-web` entry point with a source handle; neither the JSX
renderer nor a DOM shim is needed.

`logistics-browser-client.ts` binds the shared topology to the deployed gateway.
Ignite takes a single `source` value: `.readModel(...)` for display only,
`.source(...)` for a view that also sends commands, and gateway `.commands(...)`
only for callers that need no snapshots, emitted events, or replay. Browser-local
details such as form inputs and latest-event display remain element concerns.
REST ingress stays in the server HTTP adapter and reaches the same actor behavior.

Source factory options are gateway/transport config, not actor identity:

```ts
const shipmentSource = logistics.actors.shipment.readModel({
  gateway: {
    url: gatewayUrl,
    scope: {
      params: { tenantId: currentTenant },
    },
  },
  clientVersion: 'logistics-control-tower',
});
```

The actor identity is already selected by `logistics.actors.shipment`. Reserve
`gateway.scope.kind` for intentional public projection aliases. Parameters in
the snippet are client requests, not tenant isolation. Use `.session(...)` only
when the host manages the two handles separately. Use `session.readModel`
for read-only projection and `session.commands` for command-only work. Close
both with `session.close()` during teardown. For a single Ignite view that
needs both, use `.source(...)`, not `session.commands`.

Project snapshots with `states(snapshot)`. Define plain named functions in
`commands: ({ source: actor }) => ...` and send through that source. Generic
browser clients can use `createReadModelClient(...)` or `.readModel(...)`
without Ignite.

`server-runtime-gateway.ts` starts the server node with `serveNode` and
uses `serveHttp(runtime).for(logistics.actors.shipment)` for REST
ingress routes. `worker-websocket-runtime.ts` starts the WebWorker runtime node
with `startNode` and the browser runtime transport options.
`worker-runtime.ts` starts the Service Worker proof node with the same
`startNode` API from `@actor-web/runtime/browser` and the
`createMessagePortTransport` adapter from `@actor-web/runtime/transport`.
Service-worker ownership remains part of the shared topology while
service-worker registration stays in the example browser shell.

## Demo Flow

1. The Ignite UI submits a shipment through REST when
   `VITE_ACTOR_WEB_REST_URL` is configured; otherwise it falls back to gateway
   commands for local/dev topology proof.
2. The server shipment actor emits `SHIPMENT_CREATED` and `ROUTE_REQUESTED`.
3. When the worker runtime is connected, the server asks the worker routing
   actor to `PLAN_ROUTE`; the Control Tower also subscribes to the routing actor
   source so the worker-owned projection is visible separately.
4. The worker returns a deterministic carrier, ETA, and route note.
5. The server shipment actor applies `ASSIGN_ROUTE` and emits `ROUTE_ASSIGNED`.
6. In simulation mode, the server runtime simulates provider lifecycle progress:
   label scan, truck pack, outbound scan, then deterministic delivered/returned
   completion.
7. In manual mode, the Provider HQ console sends the lifecycle signals instead
   of the server timers and processes queued shipments one at a time.
8. Subscribed browser hosts receive live gateway snapshots/events without
   polling.

The control tower shows the actor's shipment timeline and keeps a log of live
gateway events observed while mounted. It shows five entries per page so an
operator can inspect previous updates without losing the latest projection.

## Boundary Guidance

Use the names consistently:

- Node: an actor-owning runtime process, such as the server runtime or worker
  runtime.
- Transport: runtime-to-runtime actor messaging through `MessageTransport`.
- Gateway: client projection/control edge for thin hosts. This demo backs it
  with WebSocket, but it is not the same thing as inter-node transport.
- Source: projection, command, or combined handle for one actor.
- Commands: Ignite host actions defined in the `commands` option of
  `igniteCore(...)` and routed through the active source.

REST is a conventional ingress adapter for clients that do not want to hold a
live socket. The service worker path remains a browser-local topology proof, not
direct production server-to-service-worker transport. The browser host submits
shipment creation intent but does not own in-transit, delivered, or returned
lifecycle decisions; those updates are server-owned demo signals streamed back
over the gateway.
