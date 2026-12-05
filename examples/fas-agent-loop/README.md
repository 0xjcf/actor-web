# Actor Workflow Dashboard

**Archived integration reference, still runnable.** This example pairs headless
Actor-Web state with an Ignite Element dashboard. The browser page projects
the orchestration baseline; the accompanying topology also demonstrates lattice
and hybrid coordination. The directory and fixture names preserve their history;
this example neither requires FAS nor runs the agent-starter operator workflow.

<!-- Browser entry in examples/vite.config.ts and coordinator fixture in fas-browser-runtime.ts. -->

Run `pnpm examples` from the Actor-Web root and open
`http://127.0.0.1:4173/fas-agent-loop/` for the deterministic dashboard.
For the SDLC learning path, start with the
[Parallel SDLC Teams walkthrough](../../docs/examples/agent-app-north-star.md#1-parallel-sdlc-teams-assignments-and-orchestration).

## Orchestration baseline

The browser dashboard starts both nodes in-process with `startRuntime`. The
Node integration fixture still uses real WebSocket transports and a gateway.
Both hosts run the same task loop.

`startFasAgentLoopExample()` drives the workflow directly:

- `taskBoard` accepts the task.
- The coordinator asks `plannerAgent`, `implementerAgent`, `verifierAgent`, and
  `reviewerAgent` in order.
- Validation failures and review rejection loop back to `implementerAgent`.
- The deterministic tool registry keeps the example reproducible.

One coordinator owns ordering, timeouts, retries, and the progress projected to
the dashboard.

Each task ID is bound to its original title and prompt for the life of the
runtime. Identical requests share an in-flight run or return its existing
completed or blocked result. Editing the input requires a new ID. The task actor
accepts the start only once, before the coordinator calls any specialists.

The example now points at the neutral CLI v3 conformance surface in
`@actor-web/testing` rather than treating this topology as the runtime contract
itself. Consumers should prove their adapter against
`getControlPlaneConformanceFixture()` and the fixed scenario list:
`success`, `rejection`, `interruption_resume`, `duplicate_suppression`,
`stale_projection`, and `operator_reconciliation`.

## Stigmergic lattice

The same topology also declares a `workspace` lattice actor plus dependency
driven agents:

- `latticePlanner` observes `task.brief`.
- `latticeImplementer` observes `execution.plan`.
- `latticeVerifier` observes `implementation.patch`.
- `latticeReviewer` observes `verification.result`.
- `latticeImplementer` also observes `review.findings` with `everyVersion`, so
  each review finding version can reactivate coding.

The agents do not point at each other. They observe artifacts in the workspace
environment, and `@actor-web/lattice` derives registrations and subscriptions
from the topology. A task-specific runtime must scope artifact `key` values to a
task/session identifier, or another equivalent namespace, so concurrent runs do
not share activation state. This reusable example leaves placeholder keys open
only to describe the artifact contract rather than one task instance.

For a runnable two-consumer example with ticket/revision keys, targeted
delivery, timeout redelivery, and acknowledgment, see
[Artifact readiness with Lattice](../../docs/site/guides/lattice-readiness.md).

## Hybrid

`hybridCoordinator` demonstrates the mixed model:

- The coordinator publishes the kickoff `task.brief` artifact.
- Agents self-organize through lattice artifacts.
- The coordinator observes `review.approved`.
- Budget, timeout, cancellation, and human gates stay with the coordinator.

No runtime mode switch is required. The hybrid coordinator is just another actor
declaring an artifact dependency while retaining direct ask/send for transactional
control.
