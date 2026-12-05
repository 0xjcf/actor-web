---
title: Messages — send, ask, emit
description: The three ways information moves between actors, and the declarative MessagePlan.
---

# Messages: send, ask, emit

Actors only communicate by messages. There are three movements, and a handler's
return value chooses between them.

## What a handler returns

A handler returns an `ActorHandlerResult` with any of these fields:

```ts
return {
  context: nextState,                 // replace this actor's state
  reply: { ok: true },                // 1-to-1 response to an ask(...)
  emit: [{ type: 'THING_HAPPENED' }], // 1-to-many broadcast to subscribers
};
```

- **`context`** — the next state (omit to leave unchanged).
- **`reply`** — the value an `ask` caller receives.
- **`emit`** — domain events broadcast to anyone subscribed (see
  [Subscriptions & events](/concepts/subscriptions-and-events)).

## send vs ask (from the caller side)

- **`send(message)`** returns `Promise<void>`. It's fire-and-forget with respect
  to the actor: a resolved send does not confirm delivery or a state change.
  For example, the runtime can log and dead-letter a failed remote delivery
  without rejecting the caller's promise.
- **`ask(message, timeout?)`** returns a promise for the actor's reply. The
  request starts when you call `ask`; use `await`, return the promise to your
  caller, or handle it with `.then()` and `.catch()`. A failed remote write
  or missing reply rejects the promise; a timeout does not cancel the actor's
  work or prove that the command did not run.

Choose based on whether you need a reply, not whether the message changes state.
Use `send({ type: 'INCREMENT' })` if you don't need the result,
`ask({ type: 'READ' })` to query, or `ask({ type: 'INCREMENT' })` if the handler
replies with the new count and you need it.

This is a common actor pattern: [Akka](https://doc.akka.io/libraries/akka-core/current/typed/interaction-patterns.html)
uses `tell` for one-way messages and `ask` for request/reply.
[Erlang/OTP's `gen_server`](https://www.erlang.org/doc/apps/stdlib/gen_server.html)
uses `cast` and `call` for the same distinction. A request/reply handler can
update state and return a result; it isn't limited to read-only queries.

Reading `getSnapshot()` (or a source's `snapshot()`) right after `await send()`
may still show the old context. For UI updates, subscribe to the read model.
When subsequent work depends on the command's outcome, use `ask` with an
explicit reply rather than relying on an immediate snapshot read.

## Talking to *other* actors: MessagePlan

To message a peer, a handler returns a **`MessagePlan`** — a declarative
instruction (or array of them) that the runtime executes:

```ts
// point-to-point tell
{ to: pipelineRef, tell: { type: 'ADVANCE' } }

// request/response, folded back as a domain event
{ to: peerRef, ask: { type: 'QUERY' }, onOk: (r) => ({ type: 'GOT', r }) }
```

`mode` is optional and defaults to `'fireAndForget'`, the only delivery mode —
delivery can be dropped and `tell` does not wait for an actor acknowledgement.
Remote frames may still be retried at the [transport layer](/concepts/transport).
Use `ask` when you need a reply, or design an application-level
acknowledgement and deduplication protocol when retries are required. Because
the plan is *data*, the decision of what to send stays pure and testable; the
runtime owns the I/O.

## Directed vs broadcast — when to use which

- Use **`emit`** when you're announcing a fact and don't care who listens
  (decoupled, choreography-friendly).
- Use a **`SendInstruction`** when you specifically need *this* actor to do
  *that* thing (directed, orchestration).

See [Subscriptions & events](/concepts/subscriptions-and-events) for how emitted
events reach other actors.
