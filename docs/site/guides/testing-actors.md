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
before sending the command, then release the subscription when the test ends:

```ts
const events: unknown[] = [];
const unsubscribe = readModel.subscribeEvent(
  (event) => events.push(event),
  { types: ['COUNT_CHANGED'] },
);

try {
  await counter.ask({ type: 'INCREMENT' });
  expect(events).toMatchObject([{ type: 'COUNT_CHANGED' }]);
} finally {
  unsubscribe();
}
```

## Determinism in tests

- Prefer `ask` over `send` when the assertion depends on a reply. The reply
  doesn't wait for other actors to handle events emitted by the command.
- Use the system's `flush()` to drain mailboxes when coordinating several actors.
- Keep time and randomness in tools, so tests inject fixed values instead of
  fighting real clocks.

## Analyze the machine

For machine-based actors, guard the state machine itself with
[`@actor-web/testing`](/api/testing):

```ts
import { assertNoUnreachableStates } from '@actor-web/testing';

it('compare machine has no dead states', () => {
  assertNoUnreachableStates(compareMachine, 'compare');
});
```

## See also

- [Actors & behaviors](/concepts/actors-and-behaviors) · [`@actor-web/testing`](/api/testing)
