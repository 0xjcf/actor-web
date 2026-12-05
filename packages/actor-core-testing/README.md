# @actor-web/testing

Testing utilities for [Actor-Web](../actor-core-runtime) applications.

Actor-Web behaviors can be driven by XState machines (`defineBehavior().withMachine(...)`).
This package collects emitted actor events, estimates state reachability (not
which transitions your tests execute), and checks agent and host conformance
contracts.

## Install

<!-- Published package name from package.json; checkout-only APIs are marked below. -->

```bash
pnpm add -D @actor-web/testing@0.3.0
```

## API

<!-- Public exports from src/index.ts; behavior from src/collect-actor-events.ts and src/state-machine-analysis.ts. -->

### `collectActorEvents(source, options?)` (checkout only)

Pass an actor's read model to record its live emitted events. Subscribe before
sending the command, optionally filter via `options.types`, and wait for the
outcome your test depends on before reading `recording.events()`. Call
`recording.close()` to stop recording; the caller still owns the read model.
This replaces the old runtime event-collector actor helper.

### `analyzeStateMachine(machine): StateAnalysisResult`

Follows explicit `on` targets from the initial state. It does not run guards or
follow `always`, `after`, or invoked actor completion transitions, so results
can differ from the states a running XState actor reaches.

### `analyzeStateMachineWithGraph(machine): Promise<StateAnalysisResult>`

Explores XState graph snapshots using the `@xstate/graph` dependency; falls
back to the static analyzer if the module cannot load or traversal fails.
Transient states traversed by `always` can be absent from the settled
snapshots. Use runtime tests for eventless transitions and guards.

### `assertNoUnreachableStates(machine, machineName?): void`

Throws when the static analyzer reports unreachable states. Use it where the
static traversal models the machine adequately. Try the
[checked reachability example](https://0xjcf.github.io/actor-web/guides/testing-actors#analyze-the-machine).

### `generateCoverageReport(machine, machineName?): string`

Returns a human-readable static reachability report (reachable / total states
and the unreachable list). The percentage is not runtime transition coverage.

### `StateAnalysisResult`

```ts
interface StateAnalysisResult {
  totalStates: number;
  reachableStates: number;
  unreachableStates: string[];
  reachablePaths: Record<string, unknown>;
  simplePaths: Array<{
    state: string;
    steps: Array<{ state: string; event: Record<string, unknown> }>;
  }>;
}
```

### Conformance helpers

Use the `get*ConformanceFixture` and `assert*ConformanceFixture` helpers to
check supplied data for agent execution, checkpoints, runtime host recovery,
and control-plane contracts. `runExecutableControlPlaneConformance(driver)`
instead exercises a target through a driver you provide.
Both are available in `0.3.0`. See the
[conformance reference](https://0xjcf.github.io/actor-web/api/testing#conformance-helpers)
for exact export names.

## See also

- [Actor-Web docs — Testing actors](https://0xjcf.github.io/actor-web/guides/testing-actors)
- [`@actor-web/runtime`](../actor-core-runtime)
