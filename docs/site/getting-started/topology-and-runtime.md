---
title: Topology & local runtime
description: Choose who starts your actors, find their references, and shut them down.
sidebar:
  order: 3
---

# Topology & local runtime

## From npm

With `@actor-web/runtime@0.3.0` installed, save this as `topology.mjs` and run
`node topology.mjs`. The topology starts the counter for you; it prints `1`
and exits. In this version, call `.source()` on a fixed actor entry to obtain
a command-capable handle.

```js
import { defineBehavior, startRuntime } from '@actor-web/runtime';
import { actor, defineActorWebTopology, node } from '@actor-web/runtime/topology';

const counterBehavior = defineBehavior()
  .withContext({ count: 0 })
  .onMessage(({ message, context }) => {
    if (message.type !== 'INCREMENT') return;
    const count = context.count + 1;
    return { context: { count }, reply: count };
  });

const topology = defineActorWebTopology({
  nodes: { local: node('local') },
  actors: {
    counter: actor({ id: 'counter', node: 'local', behavior: counterBehavior }),
  },
});

const runtime = await startRuntime(topology);
try {
  const counter = runtime.actors.counter.source();
  try {
    console.log(await counter.ask({ type: 'INCREMENT' })); // 1
  } finally {
    counter.close();
  }
} finally {
  await runtime.stop();
}
```

## From a checkout

The remaining examples use the checkout's `defineTopology()`, `.on({ ... })`,
direct fixed-actor messaging, and `.instance(params)` handles. They do not
target the npm release above.

**Building an application? Start with `defineTopology()` and `startRuntime()`.**
Declare which kinds of actors belong on each node. The runtime creates and starts
an actor system for each selected node; you don't call `createActorSystem()` too.
Actors with fixed IDs start with the node. A declared actor can also have an ID
chosen later, such as one counter per ticket.

**Embedding actors in a host that owns startup and shutdown?** Use
`createActorSystem()` and `system.spawn()` directly. Your code decides when to
create each actor and keeps its reference. You don't need a topology.

Both paths run the same [actor behavior](/getting-started/your-first-actor).
The choice is about who wires the application, not how many actors it has.

### Define the behavior once

Both startup examples use this same counter. Define it, then choose one of the
two paths below. The docs build type-checks both paths with this behavior.

```ts twoslash include onboarding-counter
import { defineBehavior } from '@actor-web/runtime';

type CounterCommand = { type: 'INCREMENT' } | { type: 'READ' };

const counterBehavior = defineBehavior<CounterCommand>()
  .withContext({ count: 0 })
  .on({
    INCREMENT({ context }) {
      const count = context.count + 1;
      return { context: { count }, reply: count };
    },
    READ: ({ context }) => ({ reply: { count: context.count } }),
  });
```

### Start actors from a topology

Suppose a board needs one total and, as tickets arrive, a separate count for
each ticket. Both use `counterBehavior`; only their identities and start times differ.

```ts twoslash
// @include: onboarding-counter
// ---cut---
import { startRuntime } from '@actor-web/runtime';
import { actor, defineTopology, node } from '@actor-web/runtime/topology';

const topology = defineTopology({
  nodes: { local: node('board') },
  actors: {
    counter: actor({ id: 'counter', node: 'local', behavior: counterBehavior }),
    ticketCounter: actor({
      id: ({ ticketId }: { ticketId: string }) => `counter-${ticketId}`,
      node: 'local',
      behavior: () => counterBehavior,
    }),
  },
});

const runtime = await startRuntime(topology);
try {
  const { counter, ticketCounter } = runtime.actors;
  await counter.send({ type: 'INCREMENT' });
  console.log(await counter.ask({ type: 'READ' })); // { count: 1 }

  const ticket = await ticketCounter.instance({ ticketId: 'T-42' });
  console.log(await ticket.ask({ type: 'READ' })); // { count: 0 }
} finally {
  await runtime.stop();
}
```

**Message a fixed actor directly. Select an instance before messaging a family.**
`actor()` and `defineTopology()` only declare. `startRuntime()` starts the fixed
`counter`, so `send()` and `ask()` already have a recipient. Keep application
code on `runtime.actors`; it doesn't need a full ref to send a message.

`ticketCounter` names a family, not a running counter. `.instance({ ticketId: 'T-42' })`
passes those parameters to the declared `id` function. The runtime finds or
creates `actor://board/counter-T-42` on the family's owning node and returns
its typed ref. Ask for `T-42` again to reach the same state; `T-43` has its own
count. If the owner wasn't started, `.instance()` rejects rather than creating
the actor elsewhere.

#### Why declare a node?

A node names the actor system that owns an actor. In `local: node('board')`,
`local` is the topology key used by `node: 'local'`; `board` is the node address
in `actor://board/counter`. A node need not be a machine or a socket: this
example runs entirely in memory.

Use `runtime.actors` for ordinary messaging. Reach for `runtime.nodes` when you
need the host itself, for example to inspect peer status or spawn an undeclared
actor into its system. `startRuntime(topology, { nodes: [...] })` can start a
subset, so check that a node is present before using it.

### Start actors directly with `system.spawn()`

For a standalone host, use the same behavior without `actor()` or a topology.
`createActorSystem()` constructs the system, `start()` starts it, and `spawn()`
creates a live actor. Keep the returned ref rather than looking up a topology key.

```ts twoslash
// @include: onboarding-counter
// ---cut---
import { createActorSystem } from '@actor-web/runtime';

const system = createActorSystem({ nodeAddress: 'board' });
await system.start();

try {
  const ref = await system.spawn(counterBehavior, { id: 'counter' });
  await ref.send({ type: 'INCREMENT' }); // Send the command; no reply is needed.
  console.log(await ref.ask({ type: 'READ' })); // { count: 1 }
} finally {
  await system.stop();
}
```

Here `nodeAddress: 'board'` supplies the identity that `node('board')` provided
in the topology. The ref again has address `actor://board/counter`. Choosing
that name does not open a port.

### Can I use both together?

Yes, in one direction: **spawn into a node the topology already started**.
For example, inside the topology example's `try` block:

```ts
const { local } = runtime.nodes;
if (!local) throw new Error('Expected the local node to be started');
const extra = await local.system.spawn(counterBehavior, { id: 'extra' });
console.log(await extra.ask({ type: 'READ' })); // { count: 0 }
```

Use `extra` or `local.system.lookup(extra.address)` to
reach it. It doesn't become a key in `runtime.actors`. Call `runtime.stop()`
for shutdown: it stops the node's system, including `extra`.

The reverse is not supported: `startRuntime()` doesn't accept an existing
system. Calling `createActorSystem()` separately creates a **second system**;
it doesn't give you the one behind `runtime.nodes.local`.

**Tool access differs.** A plain behavior receives no toolbox. After a behavior
opts in with `.withTools<T>()`, a topology actor's `tools` list scopes the tools
registered by the host. A raw `spawn()` does not inherit another actor's grants
and has no `tools` option. In a manually configured system, set `toolAccess` for
the actor's address if the registry contains tools it must not use. Without an
entry, its toolbox can see all registered tools. Prefer a declared, keyed actor
for on-demand agents that need a role-specific allowlist. See [Tools](/concepts/tools).

### Sending messages

Both startup paths infer the snapshot context and command replies from the
same behavior. Callers don't supply a reply type to `ask()`.

Use `send` when you don't need a reply. Awaiting it waits for the send operation,
not for the actor to finish handling the message. `ask` returns a promise for
the reply. Use it for a read like `READ`, or for a mutation when you need its
result: `await ref.ask({ type: 'INCREMENT' })` increments and returns the new
count in one request. See [Messages](/concepts/messages#send-vs-ask-from-the-caller-side).

You don't need a source to call `send()` or `ask()` on a fixed actor. If a
host needs a closable source, choose it based on what the host needs from
the actor:

- `.source()` for live snapshots and events **and** commands.
- `.readModel()` for observation only.
- `.commands()` for a caller that does not need projections. A local command
  source can expose snapshots, but a gateway command source does not stream them.

See [Sources & the gateway](/concepts/sources-and-gateway) and the
[Ignite Element guide](/guides/ignite-element).

## Next

- [Topology, nodes & supervisors](/concepts/topology) — the full model.
- [Multi-process deployment](/guides/multi-process-deployment) — run across nodes.
