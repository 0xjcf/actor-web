---
title: Your first actor
description: Build a counter actor with defineBehavior and run it on a local runtime.
---

# Your first actor

Build a counter, send it a message, and read the reply. Pick the example that
matches [how you installed Actor-Web](/getting-started/installation).

## From npm

With `@actor-web/runtime@0.3.0` installed, save this as `counter.mjs` and run
`node counter.mjs`. It prints `1` and exits.

```js
import { createActorSystem, defineBehavior } from '@actor-web/runtime';

const counterBehavior = defineBehavior()
  .withContext({ count: 0 })
  .onMessage(({ message, context }) => {
    if (message.type !== 'INCREMENT') return;
    const count = context.count + 1;
    return { context: { count }, reply: count };
  });

const system = createActorSystem({ nodeAddress: 'local' });
await system.start();

try {
  const counter = await system.spawn(counterBehavior, { id: 'counter' });
  console.log(await counter.ask({ type: 'INCREMENT' })); // 1
} finally {
  await system.stop();
}
```

`ask` waits for the handler's `reply`. Here, the same turn increments the
counter and returns the new value. Next, [run a topology from npm](/getting-started/topology-and-runtime#from-npm).

## From a checkout

The TypeScript examples in this section are checked when the site builds.
They demonstrate the checkout's `.on({ ... })` command table, which is not
available in `@actor-web/runtime@0.3.0`.

### 1. Define the behavior

An actor's behavior is authored with `defineBehavior`. You declare the message
union it accepts, give it an initial `context`, and handle each message by
returning the next `context`.

```ts twoslash
import { defineBehavior } from '@actor-web/runtime';

// The messages this actor accepts.
type CounterMessage = { type: 'INCREMENT' } | { type: 'DECREMENT' };

export const counter = defineBehavior<CounterMessage>()
  .withContext({ count: 0 })
  .on({
    INCREMENT: ({ context }) => ({ context: { count: context.count + 1 } }),
    DECREMENT: ({ context }) => ({ context: { count: context.count - 1 } }),
  });
```

A few things to notice:

- `.on()` selects a handler using `message.type`. Each handler receives
  `{ message, context }`; here the command has no payload, so we only need `context`.
  Use `.onMessage(fn)` instead when a single function handles the union.
- Returning `{ context }` replaces the actor's state — the OTP `gen_server`
  pattern. Return nothing to leave state unchanged.
- `count` is inferred as `number` from `withContext({ count: 0 })`, so
  `context.count + 1` is checked. Try changing it to a string and the build
  fails.
- Pass the behavior directly to `actor({ behavior: counter, ... })` or
  `system.spawn(counter)`. Neither needs a trailing `.build()`.

### 2. What a handler can return

A handler returns an `ActorHandlerResult`, any of these fields:

- `context` — replace this actor's state.
- `reply` — respond to an `ask(...)` caller (1-to-1).
- `emit` — broadcast domain events to subscribers (1-to-many). This is how
  other actors react to you — see
  [Subscriptions & events](/concepts/subscriptions-and-events).

```ts twoslash
import { defineBehavior } from '@actor-web/runtime';
// ---cut---
type CounterMessage = { type: 'INCREMENT' } | { type: 'DECREMENT' };

const counter = defineBehavior<CounterMessage>()
  .withContext({ count: 0 })
  .on({
    INCREMENT: ({ context }) => {
      const count = context.count + 1;
      // Update state AND announce the change as a fact.
      return { context: { count }, emit: [{ type: 'COUNT_CHANGED', count }] };
    },
    DECREMENT: ({ context }) => ({ context: { count: context.count - 1 } }),
  });
```

## Next steps

- [Subscriptions & events](/concepts/subscriptions-and-events) — let another
  actor react to `COUNT_CHANGED`.
- [Topology and local runtime from a checkout](/getting-started/topology-and-runtime#from-a-checkout) — wire
  behaviors into a runnable application.
- [Examples gallery](/guides/examples-gallery) — continue from two actors
  to model calls, tools, evaluation, and recovery.
