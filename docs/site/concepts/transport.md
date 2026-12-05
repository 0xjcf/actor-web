---
title: Transport & multi-node
description: How runtime nodes talk to each other, delivery guarantees, and peer discovery.
---

# Transport & multi-node

A single topology can span multiple **nodes** — a server, a browser tab, a web
worker, a container. The **transport** is how those nodes exchange actor
messages. Crucially, behaviors don't know or care: addressing is
location-transparent, so an actor `send` resolves to an in-process mailbox or a
network hop transparently.

## Transport vs gateway

Two different edges, often confused:

- **Transport** — runtime-to-runtime. How *nodes* exchange actor messages
  (for example WebSocket between runtime hosts, or BroadcastChannel between
  same-origin browser contexts, or WebRTC `RTCDataChannel` between directly
  connected browser peers).
- **Gateway** — runtime-to-consumer. How a *UI* observes projections and sends
  commands (see [Sources & the gateway](/concepts/sources-and-gateway)).

## Delivery guarantees

Actor `send` is **at-most-once** by default: design for a dropped message, not
guaranteed delivery. The built-in transport can retry unacknowledged
`__runtime.*` frames a bounded number of times on a live connection. This
includes remote actor sends and cross-node subscription events. A retry reuses
the frame ID; the receiver suppresses duplicate IDs within its bounded
deduplication window. A wire ACK does not confirm mailbox enqueue, handler
execution, or durable delivery.

**Cross-node subscription forwarding** carries the same guarantee. When a
topology `subscription` spans two nodes, the publisher node forwards each
matching event to the subscriber actor on the peer node over this transport.
Events emitted before the subscriber's cross-node handshake is established, or
while the peer is down, are **dropped, not buffered**: there is no replay queue.
The subscriber node re-establishes the edge on reconnect, but events missed
during the outage stay missed.

For remote actor snapshot and event listeners, the runtime logs failed initial
subscription writes and re-establishes still-active subscriptions on reconnect.

## Membership & discovery

Nodes find each other through static peer maps or a runtime peer-discovery
provider. The transport tracks peer liveness (heartbeats, stale-socket
rejection, identity/incarnation replacement) so a reconnecting or replaced peer
is handled cleanly.

WebRTC keeps this split explicit: discovery and SDP/ICE signaling are
caller-owned, and the WebRTC adapter receives only a narrow bootstrap port that
opens or listens for `RTCDataChannel` instances. The adapter then runs the
runtime handshake and frame protocol over that direct channel.

## Backpressure

Outbound queues are bounded. Raw `MessageTransport.send(...)` rejects when the
queue is full or the connection drops before a queued frame can be written.
Backpressure drops also emit telemetry. In contrast, actor `send(...)` can
resolve after logging and dead-lettering a failed remote delivery. Cross-node
subscription forwards use the same bounded queue: failed forwards are logged
and dropped without blocking the publisher's emit.

## Practical guidance

- Import `MessageTransport`, custom transport factories, discovery, status,
  and telemetry from `@actor-web/runtime/transport` in the checkout.
  Continue to start Node and worker hosts from `/node` and `/browser`.
- Keep messages **JSON-serializable** — they may cross a wire.
- Don't assume a global order across senders or continuity across reconnects.
- Put durable state in adapters/stores, not actor memory, so a node restart
  doesn't lose it.
