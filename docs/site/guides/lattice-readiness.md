---
title: Artifact readiness with Lattice
description: Route work when versioned evidence matches a rule, and handle redelivery without repeating the work.
---

# Artifact readiness with Lattice

A build receipt arrives before a test proof. Should review start? With
`@actor-web/lattice`, the two producers publish what they know; neither needs
to call Reviewer or remember which input arrived first. A rule becomes ready
only when **all** its matchers have a matching artifact. Readiness is not
authorization: a board can still own the decision to move a ticket to Review.

## Declare the evidence and its consumers

The executable example below uses two fixed observers. Builder waits for a receipt;
Reviewer waits for the same receipt **and** a proof. `evidence` is the topology
key of the lattice actor; `T-42:r7` is the artifact key shared by both matchers.
Use an explicit key for each ticket and revision: matching by type alone does
not guarantee that the facts came from the same run.

This example uses the checkout's targeted routing. Published
`@actor-web/lattice@0.2.2` wires consumers by event type instead, so check
`actorKey` before acting **or acknowledging**. Keep `activationId`
deduplication after upgrading; retries are intentional.

<<< ../../../packages/actor-lattice/examples/readiness.test.ts#rules

## Start, publish, and acknowledge

Start the topology with `startRuntime(...)`, then call `wireLatticeRuntime(runtime)`
**once for that started runtime**. Wiring installs the routes, registers the
rules, and schedules timeout checks. Keep the returned handle: on shutdown, call
`await wiring.stop()` before `await runtime.stop()`. All declared participant
nodes must be started. Producers publish through the ordinary actor handle,
`const { evidence } = runtime.actors`:

<<< ../../../packages/actor-lattice/examples/readiness.test.ts#publish

Below, `flush()` drains the test mailboxes so the assertions don't depend on
wall-clock timing. The test disables the automatic timeout check and advances
it manually. In an application use real publication timestamps and let the
default scheduler run. After building the checkout packages, type-check and run
this example with `pnpm --filter @actor-web/lattice test:readiness`. The docs
workflow runs the same check against the file displayed here.

<<< ../../../packages/actor-lattice/examples/readiness.test.ts#delivery

## What delivery guarantees

- **Target.** With targeted routing, Lattice wiring delivers `DEPENDENCY_SATISFIED`
  and `ACTIVATION_TIMED_OUT` only to the actor named by that activation's `actorKey`.
  If two rules match the same publication, each gets its own activation.
  This does not change ordinary pub/sub: a separately subscribed event observer
  still sees the events it requested. Do not also subscribe a dependency actor
  manually to the raw activation stream.
- **Retries.** An activation that hasn't been acknowledged can time out and be
  delivered again with the **same** `activationId`. Make accepting the work
  idempotent by that ID and send `ACK_ACTIVATION` to the lattice after acceptance.
  A repeated delivery of already accepted work should be acknowledged again
  without repeating its effects. An actor reply is not a Lattice ACK.
- **Versions.** `once` (the default) creates one logical activation for the first
  matching set; `everyVersion` creates one for each new matching version set.
  Neither means exactly-once execution. Registering an unchanged rule under the
  same dependency ID preserves its ACK; changing the rule under that ID replaces
  it and re-evaluates existing facts.
- **Restarts.** By default the store is in memory. To recover after process loss,
  supply a journal backed by durable storage. Replay rebuilds Lattice state,
  not a consumer's external side effects or deduplication records.
