---
title: defineBehavior
description: The behavior builder API — context, machines, handlers, and inferred replies.
---

# `defineBehavior`

```ts
import { defineBehavior } from '@actor-web/runtime';

defineBehavior<TMessage, TEmitted?>(): UnifiedActorBuilder
```

Creates a fluent builder for an actor behavior. `TMessage` is the union of
messages the actor accepts; `TEmitted` (optional) is the union of events it can
emit.

## Builder methods

| Method | Purpose |
| --- | --- |
| `.withContext(initial)` | Set initial state. Infers the context type. |
| `.withMachine(machine)` | Drive state with an XState machine. |
| `.withFSM(fsm)` | Drive state with a lightweight FSM constraint map. |
| `.withTools<TRegistry>()` | Opt a standalone behavior into a typed toolbox. Does not register or grant a tool. |
| `.onMessage(handler)` | Catch-all message handler. |
| `.on({ TYPE: handler })` | One handler per command; infers each explicit reply, including async replies. |
| `.onTransition({ TYPE: handler })` | Per-message handlers (requires a machine/FSM). Optional — see below. |
| `.onStart(fn)` / `.onStop(fn)` | Lifecycle hooks. |
| `.build()` | Produce the `ActorBehavior`. **Optional** — see below. |

`withMachine` and `withFSM` are mutually exclusive. `onTransition` requires one
of them.

### Default behavior (no handlers)

With a machine or FSM attached, handlers are **optional**. An event that takes
the default path transitions the machine/FSM and resolves `ask(...)` with
`{ value, context }` if allowed. A refused transition resolves `ask(...)` with
an `ActorTransitionErrorValue` (`ok: false`, code `INVALID_TRANSITION`) without
running the handler. By contrast, an XState action that throws during
synchronous command delivery rejects the local `ask()`. See
[Using XState machines](/guides/xstate-transitions#synchronous-action-faults).

```ts
const compare = defineBehavior<CompareEvent>().withMachine(compareMachine);
```

When used with `onTransition`, `onMessage` handles events without a matching
transition handler and bypasses transition checks for those events.

### `.build()` is optional

`actor({ behavior })` and `system.spawn(...)` accept the builder directly and
build it under the hood, so you can drop the trailing `.build()`:

```ts
actor({ id: 'compare', node: 'local', behavior: defineBehavior<CompareEvent>().withMachine(compareMachine) });
```

Call `.build()` explicitly only when you need the materialized `ActorBehavior`
value (for example to inspect or reuse it). Building requires *either* a handler
(`onMessage`/`on`/`onTransition`) *or* an attached machine/FSM.

## Reply types

With `on`, each handler receives the message variant for its key.
Return an explicit `reply` on every branch to infer its type:

```ts twoslash
import { createActorSystem, defineBehavior } from '@actor-web/runtime';

const counter = defineBehavior<{ type: 'READ' } | { type: 'LABEL'; prefix: string }>()
  .withContext({ count: 0 })
  .on({
    READ: ({ context }) => ({ reply: context.count }),
    LABEL: async ({ context, message }) => ({ reply: `${message.prefix}${context.count}` }),
  });

const system = createActorSystem({ nodeAddress: 'local' });
await system.start();
try {
  const ref = await system.spawn(counter, { id: 'counter' });
  const count = await ref.ask({ type: 'READ' }); // number
  const label = await ref.ask({ type: 'LABEL', prefix: '#' }); // string
  console.log(count.toFixed(0), label.toUpperCase());
} finally {
  await system.stop();
}
```

For a separately declared protocol, associate each command with a reply using
`ActorRequest<Message, Reply>`. It adds no wire fields. This works with
`onMessage` and machine/FSM handlers too; include `ActorTransitionErrorValue`
in the reply union if a transition can be refused. In an unkeyed handler,
`satisfies ReplyOf<typeof message>` can check a returned reply against the
narrowed command. Without a reply contract, `ask()` returns `unknown`;
narrow or validate the result before using it.

## The handler

Plain `.onMessage(fn)` and `.on({ TYPE: fn })` callbacks receive **only**
`{ message, context }`. Read state from `context` and return the next state;
the runtime, not the callback, drives the actor instance and its machine.
Both synchronous and asynchronous handlers are supported.

An effectful behavior can opt in to a third field, `tools`, using
`.withTools<TRegistry>()` or a tool-enabled topology factory. Tool access is
still enforced at execution. See [Tools](/concepts/tools).

**Migration:** change `.onMessages(table)` to `.on(table)`. Replace
`actor.getSnapshot().context` with `context`. Use `.withMachine()` or
`.onTransition()` for machine transitions, not `actor.send()`. If a handler
used `await ask(child, ...)`, don't replace it with `await child.ask(...)`:
record the pending operation, end the turn, and handle its correlated completion
in another turn. Host code can still `await ref.ask(message)`.

### `ActorHandlerResult`

```ts
{
  context?: TContext;   // replace state (omit = unchanged)
  reply?: unknown;      // 1-to-1 response to ask(...)
  emit?: unknown[];     // 1-to-many domain events to subscribers
}
```

### Returning a `MessagePlan`

To message other actors, return a send/ask instruction (or array):

```ts
{ to: ref, tell: message } // mode?: 'fireAndForget' — optional, the only delivery mode
{ to: ref, ask: message, onOk: (r) => domainEvent, onError?: (e) => domainEvent }
```

## `defineFSM`

```ts
defineFSM<TMessage, TContext, TState>(fsm): ActorFSMDefinition
```

Helper to author a typed FSM constraint map for `withFSM`. See
[State & machines](/concepts/state-and-machines).

## See also

- [Actors & behaviors](/concepts/actors-and-behaviors)
- [Messages](/concepts/messages)
