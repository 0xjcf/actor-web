---
title: Production operations
description: Deployment lanes, runtime status, telemetry, and incident triage for Actor-Web runtimes.
---

# Production operations

Actor-Web ships a local-first runtime plus the pieces needed to run nodes in
production — transport, gateway, telemetry, and discovery. This page is the map;
the full procedures live in the
[Production Operations Runbook](https://github.com/0xjcf/actor-web/blob/main/docs/operations/actor-web-production-operations.md).

## Deployment lanes

The runbook defines progressive lanes — local demo, staging, production — so you
adopt only the hardening you need. Each lane is explicit about what is proven vs.
what an app must still provide (durable storage, secrets, TLS).

## Ownership boundary

Actor-Web owns runtime behavior, transport, gateway projection, and telemetry
*surfaces*. Your deployment owns process supervision, TLS termination, secret
rotation, durable storage, and alerting. The runbook draws this line precisely so
nothing falls between the two.

## Runtime status & telemetry

- **Transport status** — `serveNode(...)` exposes `getTransportStatus()` and
  `getPeerStatus(nodeAddress)`. It does not install an HTTP status route.
  The logistics example registers `/runtime/status` through `serveHttp(...)`
  to expose peer health and counters; it does not report gateway stream or
  replay state.
- **Telemetry** — pass a `transport.telemetry` observer and configure a sink
  explicitly. Import the exporter from `@actor-web/runtime/transport` and the
  Node JSONL sink from `@actor-web/runtime/node`. The logistics process
  launchers enable that sink only when `ACTOR_WEB_TELEMETRY_JSONL` is set. That
  variable is example configuration, not a `serveNode(...)` setting.
  OpenTelemetry wiring is application-owned.
- **Gateway replay** — inspect gateway client state and events separately from
  transport status. The default replay tail is bounded and in memory. To use
  durable storage, supply a provider to `/node`'s `createRuntimeGatewayHub(...)`;
  `serveNode(...)` does not expose the `replayStorage` option. After a gateway
  socket closes, ordinary client handles must be replaced; see
  [Recovering from a disconnect](/concepts/sources-and-gateway#recovering-from-a-disconnect).

## Incident triage

The runbook includes focused runbooks for the failure modes the transport layer
surfaces:

- Stale-peer and rejected-peer triage (membership/incarnation issues).
- Replay recovery (gateway sequence gaps).
- Duplicate-drop and backpressure incidents (delivery and queue limits).

Each is a short, observable checklist tied to the telemetry the runtime emits.

## Delivery guarantees in production

Actor `send` is **at-most-once** by default. Bounded retry and deduplication
apply to transport frames, including those that carry remote actor sends or
cross-node subscription events. A transport ACK does not mean an actor
processed the message. Design for dropped messages. See
[Transport](/concepts/transport).

::: warning Not yet production-hardened
The automated logistics checks exercise separate processes on one machine, not
a multi-host deployment. Validate network reachability, TLS, supervision, and
any custom storage and telemetry integrations in your own environment.
:::
