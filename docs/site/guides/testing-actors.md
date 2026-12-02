---
title: Testing actors
description: Deterministic behavior tests, asserting state and emitted events, and analyzing machines.
---

# Testing actors

Because behaviors are deterministic — pure decisions from `message` + `context`,
with I/O behind [tools](/concepts/tools) — they test without mocks of global
state. Feed a message, assert the result.

## Drive an actor and assert state

Use a local runtime's actor handle and a separate read model. Here the test uses
`ask` for a mutation so it can wait for the counter's reply before asserting
the local snapshot. `await send(...)` alone doesn't wait for the state change:

```ts
const runtime = await startRuntime(topology);
const counter = runtime.actors.counter;
const readModel = counter.readModel();

await counter.ask({ type: 'INCREMENT' });
expect(readModel.snapshot().context.count).toBe(1);

await runtime.stop();
```

## Assert emitted events

Observe the actor's read model to test the events it publishes. Subscribe
before sending the command and wait for the event itself, then release the
subscription when the test ends:

```ts
let unsubscribe = () => {};
const changed = new Promise<unknown>((resolve) => {
  unsubscribe = readModel.subscribeEvent(resolve, { types: ['COUNT_CHANGED'] });
});

try {
  await counter.send({ type: 'INCREMENT' });
  expect(await changed).toMatchObject({ type: 'COUNT_CHANGED' });
} finally {
  unsubscribe();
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
check with [`@actor-web/testing`](/api/testing):

```ts
import { assertNoUnreachableStates } from '@actor-web/testing';

it('compare machine has no dead states', () => {
  assertNoUnreachableStates(compareMachine, 'compare');
});
```

This is a structural check, not runtime coverage. Test the actual XState actor
for eventless transitions, guards, timers, and invoked work.

## See also

- [Actors & behaviors](/concepts/actors-and-behaviors) · [`@actor-web/testing`](/api/testing)
