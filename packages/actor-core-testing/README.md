# @actor-web/testing

Testing utilities for [Actor-Web](../actor-core-runtime) applications.

Actor-Web behaviors can be driven by XState machines (`defineBehavior().withMachine(...)`).
This package estimates state reachability. It does not measure which
transitions your tests execute.

## Install

```bash
pnpm add -D @actor-web/testing
```

## API

### `analyzeStateMachine(machine): StateAnalysisResult`

Follows explicit `on` targets from the initial state. It does not run guards or
follow `always`, `after`, or invoked actor completion transitions, so results
can differ from the states a running XState actor reaches.

```ts
import { analyzeStateMachine } from '@actor-web/testing';

const result = analyzeStateMachine(compareMachine);
// result.unreachableStates, result.reachablePaths, result.simplePaths
```

### `analyzeStateMachineWithGraph(machine): Promise<StateAnalysisResult>`

Explores XState graph snapshots when `@xstate/graph` is installed; falls back
to the static analyzer if the module is unavailable or traversal fails.
Transient states traversed by `always` can be absent from the settled
snapshots. Use runtime tests for eventless transitions and guards.

### `assertNoUnreachableStates(machine, machineName?): void`

Throws when the static analyzer reports unreachable states. Use it where the
static traversal models the machine adequately:

```ts
import { assertNoUnreachableStates } from '@actor-web/testing';

it('has no unreachable states', () => {
  assertNoUnreachableStates(compareMachine, 'compare');
});
```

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

## See also

- [Actor-Web docs — Testing actors](https://github.com/0xjcf/actor-web)
- [`@actor-web/runtime`](../actor-core-runtime)
