---
"@actor-web/runtime": minor
"@actor-web/testing": minor
"@actor-web/cli": minor
"@actor-web/agent": minor
"@actor-web/lattice": minor
"@actor-web/labs-mesh": patch
---

Breaking public API reduction for the 0.x packages. Import core actor factories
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
