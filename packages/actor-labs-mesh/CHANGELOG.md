# @actor-web/labs-mesh

## 0.1.3

### Patch Changes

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

- Updated dependencies
- Updated dependencies [b9f60d2]
- Updated dependencies [a51244e]
- Updated dependencies [f06ba57]
  - @actor-web/runtime@0.5.0

## 0.1.2

### Patch Changes

- Update the runtime dependency to `@actor-web/runtime@0.4.0`. No mesh API changes.

## 0.1.1

### Patch Changes

- Updated dependencies [f91b528]
  - @actor-web/runtime@0.3.0

## 0.1.0

### Minor Changes

- 3754edc: Add the experimental labs mesh package with membership, directory propagation,
  and next-hop routing primitives.

### Patch Changes

- Updated dependencies [1a38459]
- Updated dependencies [c1e98a8]
- Updated dependencies [c79f2dc]
  - @actor-web/runtime@0.2.1

## 0.0.0

### Patch Changes

- Initial experimental package scaffold.
