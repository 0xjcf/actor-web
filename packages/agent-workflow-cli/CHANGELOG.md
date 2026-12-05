# Changelog

## 0.2.0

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

- a51244e: Use `runtime.actors.<key>` for local application messages and sources. Fixed actors have `send` and `ask`; actor families select a concrete actor with `.instance(params)`. The top-level `runtime.<key>` shorthand, `.actor()` full-ref alias, and `requireActor(key)` / `getActor(key)` methods on local runtimes and node hosts are deprecated but remain compatible. Node adapters that need a fixed actor's full ref use `node.actors.<key>.require()` (or `.get()` for optional access). Topology actor keys no longer overwrite runtime members such as `actors` and `stop`.
- Updated dependencies
- Updated dependencies [b9f60d2]
- Updated dependencies
- Updated dependencies [a51244e]
- Updated dependencies [f06ba57]
  - @actor-web/runtime@0.5.0
  - @actor-web/agent@0.4.0

## 0.1.2

### Patch Changes

- Update the packaged dependencies to `@actor-web/agent@0.3.0` and `@actor-web/runtime@0.4.0`. The host uses the canonical runtime API names internally; CLI commands are unchanged.

## 0.1.1

### Patch Changes

- Updated dependencies [f91b528]
  - @actor-web/runtime@0.3.0
  - @actor-web/agent@0.2.2

## 0.1.0

### Patch Changes

- 001b908: Mark `@actor-web/cli` as publishable for its first stable release surface by
  aligning release metadata, cleaning packed artifacts, and covering the tarball
  consumer contract.
- Updated dependencies [1a38459]
- Updated dependencies [c1e98a8]
- Updated dependencies [c79f2dc]
  - @actor-web/runtime@0.2.1
  - @actor-web/agent@0.2.1

This package uses Changesets for release notes.

The first stable `@actor-web/cli` changelog entry will be generated during the
approved versioning flow.
