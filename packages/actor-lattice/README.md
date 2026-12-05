# @actor-web/lattice

Artifact and dependency coordination for Actor-Web.

The lattice package models stigmergic coordination: actors declare the artifacts
they observe, and the lattice turns matching artifact facts into activation
events. Actors do not need direct references to each other.

## Install

<!-- Published package names from package.json and the release dependency on @actor-web/runtime. -->

```bash
npm install @actor-web/runtime@0.3.0 @actor-web/lattice@0.2.2
```

**Version note:** Published `@actor-web/lattice@0.2.2` wires consumers by
event type, not by target. On that release, check the
event's `actorKey` before acting or sending `ACK_ACTIVATION`. The repository
checkout routes both activations and timeout notifications by `actorKey`.

## Public API

<!-- Public entry points from src/index.ts; routing and wiring lifetime from src/runtime.ts. -->

| Export | Use for |
| --- | --- |
| `lattice({ id, node, timeoutMs?, journal? })` | Declare a lattice actor in a topology |
| `dependsOn({ id, node, behavior, dependencies })` | Declare an actor plus serializable artifact dependencies |
| `wireLatticeRuntime(runtime, options?)` | Register dependencies, subscribe activation events, and schedule timeout checks |
| `collectLatticeActors(topology)` | Inspect lattice actors declared in a topology |
| `collectLatticeRegistrations(topology)` | Derive dependency registrations from topology metadata |
| `collectLatticeSubscriptions(topology)` | Inspect logical lattice-to-consumer delivery edges |
| `createLatticeActor(...)` | Build a lattice actor behavior directly |
| `createEventStoreLatticeJournal(...)` | Event-store-backed journal seam for replay |

Implement `LatticeJournal` to use a custom journal or `LatticeRuntimeScheduler`
to control timeout checks. Use the declaration and inspection functions above
instead of reading or writing topology metadata keys directly. Use
`createContentHash` to hash artifact data; the underlying serializer is internal.

## When to use it

Use a direct `send` or `ask` to assign work to a known actor, and ordinary
subscriptions to announce a live event. Use Lattice when work becomes ready
because a set of versioned facts exists, independently of publication order.

## Example: review readiness

This example describes the checkout's targeted delivery. On `0.2.2`,
non-target consumers may see the same event and must ignore it without ACKing.

Builder needs a build receipt; Reviewer needs the receipt **and** a test proof
for the same ticket revision. In the topology these are two `dependsOn` actors.
Here is Reviewer's rule:

```ts
const reviewRule = {
  lattice: 'evidence',
  requires: [
    { type: 'build.receipt', key: 'T-42:r7' },
    { type: 'test.proof', key: 'T-42:r7' },
  ],
};
```

`evidence` is the topology key of the lattice actor, **not** the artifact key.
Start the topology and call `await wireLatticeRuntime(runtime)` once for that
runtime. Send `PUBLISH_ARTIFACT` to `runtime.actors.evidence`. The first receipt
activates Builder only. Once both facts match, Reviewer gets its own activation.
Stop the wiring before stopping the runtime to remove its routes and timer.

See the [guide](https://0xjcf.github.io/actor-web/guides/lattice-readiness).
After building the checkout packages, type-check and run the
[two-consumer example](examples/readiness.test.ts) with
`pnpm --filter @actor-web/lattice test:readiness`.

## Semantics

- Artifact publications are facts.
- An equivalent registration under the same ID preserves activation history;
  changing the rule under that ID replaces it and evaluates existing facts.
- `mode: 'once'` activates on the first matching artifact set.
- `mode: 'everyVersion'` activates for each new matching artifact version.
- With targeted routing, wired consumers receive only their own activations
  and timeout notifications.
  Unacknowledged work can be redelivered with the same `activationId`. Deduplicate
  side effects by that ID and explicitly send `ACK_ACTIVATION` after acceptance;
  a handler reply is not an ACK. Transport is still at-most-once per attempt.
- Replay rebuilds lattice state from journaled facts. Replay does not re-run
  external side effects.

## License

MIT
