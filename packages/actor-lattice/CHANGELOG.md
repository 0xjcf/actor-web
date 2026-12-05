# @actor-web/lattice

## 0.3.0

### Minor Changes

- b9f60d2: Breaking public API reduction for the 0.x packages. Import core actor factories
  from `@actor-web/runtime` (including in browsers) and topology declarations
  from `@actor-web/runtime/topology`. Use `/transport` for routing and transport
  adapters, `/execution` for admission, receipts and checkpoints, `/source` for
  ref-backed sources, `/browser` for gateway clients, and `/node` for server hosts.
  Concrete actor classes, registry internals, and test fixtures are no longer
  exported. Replace `system.spawnEventCollector()` with `collectActorEvents`
  from `@actor-web/testing` on an actor read model.

  Use `createAgent` from `@actor-web/agent`, `createAgentRunner` from `/runner`,
  `bindAgentSpec` from `/portable`, and `createAgentLoopBehavior` and
  `createLlmToolRegistry` from `/loop`. The CLI no longer exports its loader,
  parser or package metadata internals; Lattice no longer exports metadata symbols
  or its serialization helper. See the **Migrating existing imports** section of
  the API reference for replacements. No wire protocol changes are required.

### Patch Changes

- c34c41a: Route activations, timeout notifications, and retries only to the declared dependency actor. Equivalent re-registration no longer resets acknowledgments, including after journal replay. Ordinary event subscriptions and at-most-once transport are unchanged.
- a51244e: Use `runtime.actors.<key>` for local application messages and sources. Fixed actors have `send` and `ask`; actor families select a concrete actor with `.instance(params)`. The top-level `runtime.<key>` shorthand, `.actor()` full-ref alias, and `requireActor(key)` / `getActor(key)` methods on local runtimes and node hosts are deprecated but remain compatible. Node adapters that need a fixed actor's full ref use `node.actors.<key>.require()` (or `.get()` for optional access). Topology actor keys no longer overwrite runtime members such as `actors` and `stop`.
- Updated dependencies
- Updated dependencies [b9f60d2]
- Updated dependencies [a51244e]
- Updated dependencies [f06ba57]
  - @actor-web/runtime@0.5.0

## 0.2.3

### Patch Changes

- Update the runtime dependency to `@actor-web/runtime@0.4.0` and use its canonical API names internally. The lattice API is unchanged.

## 0.2.2

### Patch Changes

- Updated dependencies [f91b528]
  - @actor-web/runtime@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies [1a38459]
- Updated dependencies [c1e98a8]
- Updated dependencies [c79f2dc]
  - @actor-web/runtime@0.2.1

## 0.2.0

### Minor Changes

- 774d077: Prepare the 0.2.0 release line across the public package surface.

  - First-publish `@actor-web/agent` with the standard runtime-hosted LLM loop,
    typed `llm` tool adapter, and errors-as-data agent event contract.
  - First-publish `@actor-web/lattice` with artifact coordination,
    dependency-based activation, runtime wiring, timeout re-emission, and journal
    replay seams.
  - Ship the runtime changes accumulated since 0.1.0, including bounded restart
    behavior that now permanently stops crash-looping actors after their declared
    restart budget, branded string actor addresses, API-honesty removals for
    unsupported delivery modes, and the backpressured runtime transport stream
    host.
  - Keep `@actor-web/testing` in the fixed runtime/testing release group.

  Breaking runtime notes:

  - Consumers relying on the previous unbounded restart bug must now handle
    permanent actor stops after the default budget of 3 restarts per 30 seconds
    or the actor's declared supervision policy.
  - `SendInstruction` no longer exposes unsupported retry or guaranteed delivery
    modes.
  - `SpawnOptions` is narrowed to the supported actor id and supervision options.
    Application-level acknowledgement protocols remain the path for stronger
    delivery guarantees than at-most-once `send`.

### Patch Changes

- Updated dependencies [3abee61]
- Updated dependencies [9121c1a]
- Updated dependencies [774d077]
- Updated dependencies [4af688c]
  - @actor-web/runtime@0.2.0
