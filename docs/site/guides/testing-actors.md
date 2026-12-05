---
title: Testing actors
description: Deterministic behavior tests, asserting state and emitted events, and analyzing machines.
---

# Testing actors

Keep behavior decisions deterministic: derive them from the message and
context, and put I/O behind [tools](/concepts/tools). Then tests can send a
message and assert the result without mocking global state.

## Assert an actor's state and events

This example uses the **checkout** runtime's `.on({ ... })` API. It subscribes
before asking the counter to increment. The reply gates the local snapshot
assertion; the separate promise observes the emitted event itself.

```ts twoslash
import { equal } from 'node:assert/strict';
import { defineBehavior, startRuntime } from '@actor-web/runtime';
import { actor, defineTopology, node } from '@actor-web/runtime/topology';

type CountChanged = { type: 'COUNT_CHANGED'; count: number };

const behavior = defineBehavior<{ type: 'INCREMENT' }, CountChanged>()
  .withContext({ count: 0 })
  .on({
    INCREMENT: ({ context }) => {
      const count = context.count + 1;
      return { context: { count }, reply: count, emit: [{ type: 'COUNT_CHANGED', count }] };
    },
  });

const topology = defineTopology({
  nodes: { local: node('local') },
  actors: { counter: actor({ id: 'counter', node: 'local', behavior }) },
});

const runtime = await startRuntime(topology);
try {
  const { counter } = runtime.actors;
  const readModel = counter.readModel();
  try {
    const changed = new Promise<CountChanged>((resolve) => {
      readModel.subscribeEvent(resolve, { types: ['COUNT_CHANGED'] });
    });
    equal(await counter.ask({ type: 'INCREMENT' }), 1);
    equal(readModel.snapshot().context.count, 1);
    equal((await changed).count, 1);
  } finally {
    readModel.close(); // Releases this handle's event subscription.
  }
} finally {
  await runtime.stop();
}
```

## Determinism in tests

- Prefer `ask` over `send` when the assertion depends on a reply. The reply
  doesn't wait for other actors to handle events emitted by the command.
- `system.flush()` drains local mailbox queues. It is not a system-idle barrier:
  it can return while an already-dequeued async handler is still running, and
  it does not wait for timers or work on remote nodes. When an assertion
  depends on another actor finishing, wait for that actor's reply or observe
  the expected outcome.
- Keep time and randomness in tools, so tests inject fixed values instead of
  fighting real clocks.

## Analyze the machine

For machines driven by explicit `on` transitions, add a static reachability
check with [`@actor-web/testing`](/api/testing). Outside the checkout, install
`@actor-web/testing@0.3.0` and `xstate@5.30.0` to run this example:

```ts twoslash
import { assertNoUnreachableStates } from '@actor-web/testing';
import { setup } from 'xstate';

const review = setup({}).createMachine({
  id: 'review',
  initial: 'pending',
  states: {
    pending: { on: { APPROVE: { target: 'approved' } } },
    approved: { type: 'final' },
  },
});

assertNoUnreachableStates(review, 'review');
```

This is a structural check, not runtime coverage. Test the actual XState actor
for eventless transitions, guards, timers, and invoked work.

## See also

- [Actors & behaviors](/concepts/actors-and-behaviors) · [`@actor-web/testing`](/api/testing)
