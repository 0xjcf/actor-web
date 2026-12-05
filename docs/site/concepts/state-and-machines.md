---
title: State & machines
description: Context state, XState machines, and lightweight FSM constraint maps.
---

# State & machines

An actor's state is its `context`. How transitions between states are governed is
your choice: plain context updates, a full XState machine, or a lightweight FSM
constraint map.

## Plain context

The simplest model returns the next `context` from each handler:

```ts
const counter = defineBehavior<{ type: 'INC' }>()
  .withContext({ count: 0 })
  .onMessage(({ context }) => ({ context: { count: context.count + 1 } }))
  .build();
```

## XState machines

For real state-machine semantics — guarded transitions, hierarchical states —
attach an XState machine with `withMachine`. No handlers are required: by
default, an allowed event transitions the machine and `ask(...)` resolves
with `{ value, context }`.

```ts
// the machine owns transitions, guards, and (via XState actions) effects
const compare = defineBehavior<CompareEvent>().withMachine(compareMachine).build();
```

Domain events can be emitted from the machine: an XState v5 `emit(...)` action is
bridged onto the actor's event stream, reaching subscribers and the agent runtime
just like a handler's `emit` (see [Subscriptions & events](/concepts/subscriptions-and-events)).

Add an `onTransition` handler when an event needs a custom reply, context
update, or emitted fact in addition to the transition. Events with no handler
keep the default unless `onMessage` is present as a fallback:

```ts
defineBehavior<CompareEvent>()
  .withMachine(compareMachine)
  .onTransition({
    MERGE: ({ context }) => ({ context, emit: [{ type: 'MERGED' }] }),
  })
  .build();
```

If the machine refuses a transition, `ask(...)` resolves with an
`INVALID_TRANSITION` result and the transition handler does not run. A
synchronous XState action fault instead rejects the local `ask()`. See
[Using XState machines](/guides/xstate-transitions#synchronous-action-faults).

## Lightweight FSM constraint maps

When you want transition constraints without authoring an XState machine,
`withFSM` takes a small `{ initial, states }` map. The runtime itself still
depends on XState.

```ts
const fsm = defineFSM({
  initial: 'design',
  states: {
    design:    { on: { ADVANCE: 'implement' } },
    implement: { on: { ADVANCE: 'review' } },
    review:    { on: {} },
  },
});
```

The FSM is intentionally **pure and synchronous** — it only constrains which
transitions are allowed. I/O, emits, replies, and context updates belong in the
`onTransition` handlers, never in the FSM itself. A pure transition needs no
handler (the default resolves `ask(...)` with the new state); write a handler for
any event that updates context or emits.

## The rule

State *shape* lives in `context`. State *transitions* are constrained by the
machine/FSM. Side effects live in handlers. Keeping those separated is what makes
behaviors testable without a running system.
