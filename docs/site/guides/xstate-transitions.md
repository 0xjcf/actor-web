---
title: Using XState machines
description: Drive an actor with an XState machine and handle transitions with onTransition.
---

# Using XState machines

When an actor's lifecycle has real states and guarded transitions, back it with
an XState machine. The machine constrains *which* transitions are legal; your
`onTransition` handlers decide *what happens* when one fires.

## 1. Define the machine

```ts twoslash include compare-machine
import { setup } from 'xstate';

type CompareEvent =
  | { type: 'SELECT_FORK' }
  | { type: 'ACCEPT_FORK' }
  | { type: 'SEND_TO_REVIEWER' }
  | { type: 'APPROVE' };

export const compareMachine = setup({
  types: { events: {} as CompareEvent },
}).createMachine({
  id: 'compare',
  initial: 'comparing',
  states: {
    comparing: { on: { SELECT_FORK: 'comparing', ACCEPT_FORK: 'resolved', SEND_TO_REVIEWER: 'inReview' } },
    inReview:  { on: { APPROVE: 'resolved' } },
    resolved:  { type: 'final' },
  },
});
```

## 2. Attach it and handle transitions

```ts twoslash
// @include: compare-machine
// ---cut---
import { defineBehavior } from '@actor-web/runtime';

const compare = defineBehavior<CompareEvent>()
  .withMachine(compareMachine)
  .onTransition({
    ACCEPT_FORK: () => ({ emit: [{ type: 'FORK_ACCEPTED' }] }),
    APPROVE:     () => ({ emit: [{ type: 'REVIEW_APPROVED' }] }),
  })
  .build();
```

The runtime checks the machine before running a handler. Omit the handler if
all you need is the default snapshot reply after a successful transition.

## Guards and rejection

Put guards in the machine. If `SELECT_FORK` isn't allowed in `inReview`, `ask()`
resolves with an `INVALID_TRANSITION` result. The machine doesn't transition
and the handler doesn't run.

## Synchronous action faults

If an XState action throws synchronously while the runtime delivers a command,
the local `ask()` rejects instead of returning a stale snapshot. A thrown
`Error` is passed through unchanged; any other thrown value becomes the
`cause` of a new `Error`. An event queued with `self.send()` and processed by
the same XState actor before the runtime's call into XState returns belongs to
that command. Effects that ran before the throw aren't rolled back.

The runtime passes the fault to [supervision](/concepts/supervision). With the
`stop` strategy, the system emits one `actorStopped` event with reason
`supervision-stop`. A resolved `send()` does not tell you whether the action
succeeded. This `ask()` behavior does not cover startup, timer, or async
invocation faults outside the command's synchronous delivery.

## When to prefer `withFSM`

If you only need transition constraints (no hierarchy, no XState actions), use
the lightweight [`withFSM`](/concepts/state-and-machines) constraint map. You
don't need to author or import an XState machine, but Actor-Web still depends
on XState. Both approaches use `onTransition`.

## Test it

Use [`@actor-web/testing`](/api/testing) to check structural reachability for
explicit `on` transitions. Its coverage report counts reachable states, not
transitions exercised by your tests. Drive a real XState actor to verify
guards, eventless `always` transitions, timers, and invocation results.
