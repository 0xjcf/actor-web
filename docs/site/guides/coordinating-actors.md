---
title: Coordinating actors
description: Choose direct messages for assigned work, subscriptions for live events, or Lattice for artifact readiness.
---

# Coordinating actors

Choose by what the sender knows:

- **“Tester, run these checks.”** Use [`send` or `ask`](/concepts/messages) when
  you know which actor owns the work. Use `ask` if you need its reply.
- **“A ticket shipped.”** Use `emit` and subscriptions when current listeners
  should each react to a live event. The producer need not know who listens.
- **“Tell Reviewer when both the receipt and the proof exist for this revision.”**
  Use [Lattice](/guides/lattice-readiness) when readiness depends on stored,
  versioned facts that can arrive in any order, even before a rule is registered.

Use the simplest option that fits. The subscription example below needs neither
an artifact store nor acknowledgments.

## 1. Emit the fact

The producer announces what happened; it doesn't know or care who listens:

```ts
// inside compare's resolving transition
return {
  context: next,
  emit: [{ type: 'OUTCOME_RESOLVED', outcome: 'merged' }],
};
```

## 2. Wire the listeners

In a topology, declare the consumers alongside the actors. The runtime wires
them when it starts:

```ts
// Inside defineTopology({ ... }), using keys from its actors map:
subscriptions: [
  { from: 'compare', to: ['pipeline', 'actorSystem'], events: ['OUTCOME_RESOLVED'] },
],
```

Emitted events land in each subscriber's mailbox as ordinary messages, so each
consumer just handles `OUTCOME_RESOLVED` and decides its own reaction.
If your host spawns actors directly instead, use
`await system.subscribe(compareRef, { subscriber: pipelineRef, events: ['OUTCOME_RESOLVED'] })`
once the refs exist.

## Choreography vs orchestration

- **Choreography** (above) — each consumer reacts on its own. Maximally
  decoupled; the producer is ignorant of its consumers. Best when each reaction
  is independent.
- **Orchestration** — a dedicated coordinator actor subscribes and *tells* others
  what to do (via a [`MessagePlan`](/concepts/messages)). Centralizes a
  cross-cutting rule at the cost of a coordinator that knows the participants.

Both are built from the same `emit` + subscription primitives.

## Keep the decision pure

Whichever you pick, keep the *decision* a pure function of the event and push
only the *dispatch* into the handler:

```ts
function planReaction(outcome: CompareOutcome): Command[] { /* ... */ }
```

A pure `planReaction` is unit-testable with no runtime — feed an outcome, assert
the commands. This is the functional-core / imperative-shell split applied to
coordination.

## See also

- [Subscriptions & events](/concepts/subscriptions-and-events)
- [Messages](/concepts/messages)
