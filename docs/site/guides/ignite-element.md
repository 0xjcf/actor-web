---
title: Ignite Element integration
description: Drive a UI from an Actor-Web actor with igniteCore — read-model sources and command binding.
---

# Ignite Element integration

[ignite-element](https://github.com/0xjcf/ignite-element) renders web components
from a source. The checkout uses the published `3.0.0-beta.19` versions of
`ignite-element`, `@ignite-element/renderer`, and `@ignite-element/jsx-plugin`.
Actor-Web sources plug directly into the Ignite adapter.

The boundary is clean: **Actor-Web owns** topology, runtime lifecycle, source
handles, and command transport. **Ignite owns** projection and UI command
binding.

## The pattern

```tsx
/** @jsxImportSource ignite-element/jsx */
import '@ignite-element/renderer/jsx';
import { igniteCore } from 'ignite-element/actor-web/web';

const registerCompare = igniteCore({
  source: () => topology.actors.compare.source({ gateway: { url } }),
  states: ({ context }) => ({ outcome: context?.outcome ?? 'Pending' }),
  commands: ({ source: actor }) => ({
    acceptFork: () => actor.send({ type: 'ACCEPT_FORK' }),
  }),
});

registerCompare('compare-view', ({ outcome, acceptFork }) => (
  <button onClick={() => acceptFork()}>{outcome}</button>
));
```

For authored JSX styles such as `<style>{styles}</style>` with a `?raw` CSS
import, add Ignite's JSX transform to the Vite config:

```ts
import { defineConfig } from 'vite';

export default defineConfig(async () => {
  const { default: igniteJsx } = await import('@ignite-element/jsx-plugin/vite');
  return { plugins: [igniteJsx()] };
});
```

## Source factories

Each topology actor selects the Actor-Web actor identity first:

```ts
topology.actors.compare.readModel({ gateway: { url } });
```

The argument is `GatewaySourceOptions`: gateway and client transport config,
not actor identity.

```ts
type GatewaySourceOptions = {
  gateway: {
    url: string;
    scope?: { kind?: string; params?: Record<string, string> };
    auth?: RuntimeGatewayAuthProvider;
  };
  streamId?: string;
  createSocket?: (url: string) => GatewaySocket;
  clientVersion?: string;
};
```

Use `gateway.scope.params` to request tenant, document, or entity filters that
the gateway enforces. These parameters do not authorize or filter access on
their own. Override `gateway.scope.kind` only for an intentional public
projection alias. See [Authentication and scope](/concepts/sources-and-gateway#authentication-and-scope).

## Ignite mapping

Ignite takes one Actor-Web value as `source`. `commands(...)` is an Actor-Web
factory name, not a second `igniteCore` config key.

| Actor-Web factory | Capability | Pass to `igniteCore` |
| --- | --- | --- |
| `readModel(opts)` | snapshots, emitted events, transport status | `source` |
| `source(opts)` | read model plus `send` / `ask` | `source` |
| `commands(opts)` | commands and transport status; no gateway snapshots, emitted events, or replay | `source` only when Ignite does not consume a projection |
| `session(opts)` | `{ readModel, commands, close }` for hosts that manage both handles explicitly | `session.readModel` for display only; `session.commands` for commands only |

Use `ignite-element/actor-web` with an existing source handle that the app
owns, whether the Ignite runtime is headless or renders to a custom element.
Ignite releases its subscriptions without closing the handle; its owner calls
`close()` when done.

Use `ignite-element/actor-web/web` with a factory when the custom element owns
the source. Ignite acquires it on mount and calls `close()` on detach. For
example, use `source: () => runtime.actors.dashboard.readModel()` for a
display-only local dashboard or `source: () => runtime.actors.dashboard.source()`
for a dashboard that also commands. Do not return a shared application handle
from an owned factory.

## Headless runtime

With `ignite-element/actor-web` and a supplied handle, beta.19 can
`execute({ command, input })`, `get('states')`, `watch(...)`, and `on(...)`
in bare Node without a renderer or Happy DOM. `execute` returns the command's
own result, not state or captured events. Subscribe before sending to observe
live updates, and call `dispose()` when done with the headless runtime.

See [Headless agent runtime](/guides/agent-runtime) for the full runtime surface
and Actor-Web boundary rules.

## Read-model vs command source

Pick the narrowest capability:

- **`readModel(opts)`** — display-only components. Snapshots + events, no
  `send`/`ask`.
- **`source(opts)`** — components that render state and intentionally drive the
  actor.
- **`commands(opts)`** — command-only hosts that do not need gateway snapshots,
  emitted events, or replay. Local command sources need not behave like a
  command-only gateway subscription; use `.source()` if you depend on both.

This is CQRS at the UI edge: the ability to command is visible in the code, not
granted to every projection by default. See
[Sources & the gateway](/concepts/sources-and-gateway).

## Conventions

- Keep `states` inline for small mappings: `({ context }) => ({ ... })`. Reach for
  a projection helper only when the view composes multiple slices or
  loading/error rules.
- Bind named product verbs in `commands: ({ source: actor }) => ...` using
  `actor.send` or `actor.ask`. Use an object input when a command needs several
  fields so the same verb works with headless `execute`.
- Don't import runtime source-handle generics or custom runtime interfaces into
  UI code. Domain protocol types stay at the actor/domain boundary.

## Local vs gateway

For a browser-local runtime, get sources from `startRuntime(...)`.
For a server-owned runtime, point the source at the gateway URL
(`{ gateway: { url } }`). Keep the projection and command bindings the same;
handle connection status and source replacement at the host boundary.

## Try the Logistics browser demo

After [building from a checkout](/getting-started/installation#build-from-a-checkout),
start the local demo. Manual mode keeps the shipment at route assignment so
you can inspect it before provider updates arrive:

```sh
LIFECYCLE_MODE=manual pnpm examples:logistics
```

1. Open the printed **UI** URL. This loopback demo starts the backend and
   serves the page; the page starts the routing WebWorker. It does not use the
   [separate Node worker](/guides/multi-process-deployment) or authenticate
   the browser gateway.
2. Wait for the routing worker to connect, then click **Create** with the
   default Chicago destination. DevTools Network shows `POST /shipments` on
   the REST endpoint. Check for `route-assigned` in **Shipment Status** and
   `Northline Express` in **Live Shipment Projection**.
3. If the gateway socket closes while the backend is still running, the
   shipment **Transport** badge reports `disconnected`, and **Live Shipment
   Projection** may still show its last snapshot. Reload the page to create
   fresh handles. Check that the existing shipment reappears, then create
   another shipment to confirm the new projection is live.
4. Close the UI and Provider HQ tabs before pressing Ctrl-C in the launcher
   terminal. This closes the browser gateway sockets before the server stops.
