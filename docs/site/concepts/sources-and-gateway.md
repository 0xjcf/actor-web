---
title: Sources & the gateway
description: How a UI consumes actor state through read-model and command sources.
---

# Sources & the gateway

A **source** is how the outside world — usually a UI — observes and drives an
actor. Actor-Web separates the two concerns deliberately, following CQRS and
least-privilege: reading is not the same capability as commanding.

## Read-model vs command sources

Each actor in a topology exposes source factories:

- **`readModel(opts)`** — projection only: `snapshot()`, `subscribe(listener)`,
  `subscribeEvent(listener)`, transport status. No `send`/`ask`.
- **`source(opts)`** — the unified surface (read + command) for simple cases.
- **`commands(opts)`** — the command-capable surface for hosts that need
  `send(message)` / `ask(message)` without gateway snapshots, emitted events,
  or replay.
- **`session(opts)`** — paired `{ readModel, commands, close }` handles for hosts
  that own lifecycle outside an adapter.

```ts
const view = topology.actors.compare.readModel({ gateway: { url } });
const ui   = topology.actors.compare.source({ gateway: { url } });
const cmd  = topology.actors.compare.commands({ gateway: { url } });
```

Prefer `readModel` for components that only display state, `source` for
components that both display state and drive the actor, and `commands` for
callers that do not consume a projection.

## The gateway

The **gateway** is the projection/control edge between a runtime and its
consumers (a browser, a dashboard). It streams snapshots and emitted events over
a WebSocket. On a sequence gap, a full projection stream replays frames only
if the retained tail is contiguous from the requested sequence. Otherwise the
gateway sends the latest snapshot and resumes live streaming. This restores the
current view; it does not reconstruct missed events. Replay storage retains only
frames the gateway captured, not events emitted while that stream was detached.
The gateway is the consumer-facing boundary, *not* the inter-node
[transport](/concepts/transport).

`opts` is `GatewaySourceOptions` from `@actor-web/runtime/browser`: gateway configuration
(`{ gateway: { url, scope?, auth? } }`, `streamId?`, `createSocket?`,
`clientVersion?`), not actor identity. The actor is already fixed by which
factory you called. `gateway.scope.kind` defaults to the topology actor key
unless the descriptor defines a public scope alias.

## Authentication and scope

Configure `gateway.auth.verifyToken` on `serveNode` to authenticate consumer
connections. The client supplies its token as `gateway.auth.token` in the
source options; use a callback when the host obtains credentials dynamically.
Keep peer transport credentials separate from gateway credentials.

`gateway.expose` names the actors the built-in resolver can reach. It is not a
per-user authorization policy. `gateway.scope.params` carries client requests
such as tenant or document IDs; the built-in resolver matches the scope kind
but does not filter by those parameters. For protected scopes, validate the
requested scope against verified identity in `gateway.resolveScope`.
Reject unauthorized scopes explicitly, for example by throwing
`new RuntimeGatewayScopeError('forbidden', 'Scope not allowed.')` from
`@actor-web/runtime/node`. Returning `null` from the custom resolver leaves the
built-in resolver eligible to handle the request.

Calling `.readModel()` hides command methods from that client handle; it does
not make a command-capable server scope read-only. Enforce read-only access
by returning a source without `send` or `ask` from the server resolver, or
enforce command permissions separately with `gateway.commandAdmission`.

## Recovering from a disconnect

Ordinary gateway `.source()`, `.readModel()`, and `.commands()` handles do not
automatically reopen a closed WebSocket. Observe `transportStatus()` or
`subscribeTransportStatus(...)`; when the application wants to reconnect,
close the old handle and create a new one. With `createClient(...)`, recreate
the client if replacing one of its cached unified actor handles. Reattach
subscriptions and wait for the new projection before treating it as current.
In the Logistics demo, reloading the page does this.

Sequence-gap resync is different: it runs on a live connection. A fresh
subscription can restore the current snapshot, but does not prove which events
or command outcomes were missed. If a command was in flight when the socket
closed, reconcile its outcome before retrying a mutation.

## Consuming from a UI

These sources are shaped to plug straight into
[Ignite Element](https://github.com/0xjcf/ignite-element) beta.19:

```ts
import { igniteCore } from 'ignite-element/actor-web/web';

igniteCore({
  source: () => topology.actors.compare.source({ gateway: { url } }),
  states: ({ context }) => ({ outcome: context?.outcome }),
  commands: ({ source: actor }) => ({
    acceptFork: () => actor.send({ type: 'ACCEPT_FORK' }),
  }),
});
```

The view projects snapshot context into UI state; commands bind to `actor.send`
/ `actor.ask`. Domain protocol types stay at the actor boundary — the UI never
imports runtime internals.

The `/web` entry point acquires a source per element mount and closes it on
detach. For an existing application-owned handle, pass the handle to
`ignite-element/actor-web` instead and close it at application teardown.

Ignite consumes one value through its `source` option. Use `source(...)`
when the same view needs both a live projection and commands. Use `session(...)`
when the host itself manages separate read and command handles: pass
`session.readModel` to a read-only view, use `session.commands` only for
command-only callers, and call `session.close()` at teardown.
