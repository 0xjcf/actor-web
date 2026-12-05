---
title: Actors & behaviors
description: What an actor is in Actor-Web, and how defineBehavior authors its behavior.
---

# Actors & behaviors

An **actor** is an isolated unit of state that processes one message at a time.
Its **behavior** is the function that decides what happens for each message —
authored with `defineBehavior`.

## The builder

`defineBehavior` is a small fluent builder. You declare the message union, optional
state, and a handler:

```ts twoslash
import { defineBehavior } from '@actor-web/runtime';

type Msg = { type: 'PING' } | { type: 'RESET' };

export const pinger = defineBehavior<Msg>()
  .withContext({ pings: 0 })
  .on({
    PING: ({ context }) => ({ context: { pings: context.pings + 1 } }),
    RESET: () => ({ context: { pings: 0 } }),
  });
```

The builder steps:

- **`withContext(initial)`** — give the actor state. Omit it for a stateless
  actor.
- **`withMachine(machine)`** / **`withFSM(map)`** — drive state with an XState
  machine or a lightweight FSM constraint map (see
  [State & machines](/concepts/state-and-machines)).
- **`on({ TYPE: handler })`** — the default: handle each command by name and infer its reply.
- **`onMessage(handler)`** — use when one catch-all intentionally handles the union.
- **`onTransition({ TYPE: handler })`** — per-message handlers, used with a
  machine/FSM.
- **`onStart` / `onStop`** — lifecycle hooks.
- **`build()`** — materialize a behavior only if needed. Both `actor()` and `system.spawn()` accept the builder directly.

## The handler

Ordinary message handlers receive two fields:

```ts
({ message, context }) => result
```

- **`message`** — the incoming message (narrowed to its `type`).
- **`context`** — current state.
- A behavior that opts in to [tools](/concepts/tools) additionally receives
  `tools`. The host supplies its implementations. A plain handler has no actor
  instance, toolbox, or outbound `ask` callback.

What it returns is an `ActorHandlerResult` — see
[Messages](/concepts/messages) for `context` / `reply` / `emit`, and the
declarative `MessagePlan` for talking to other actors.

## Three shapes of actor

- **Stateless** — no `withContext`; pure message router.
- **Context-based** — `withContext`; the OTP `gen_server` pattern, returning the
  next `context`.
- **Machine-based** — `withMachine`/`withFSM`; transitions are constrained by a
  state machine. Handlers are optional: an event with no handler transitions and
  resolves `ask(...)` with the snapshot, so `defineBehavior().withMachine(m).build()`
  can be the whole behavior. Add an `onTransition` handler only for events that
  emit or do I/O.

All three can return facts without reading or dispatching the underlying machine.
