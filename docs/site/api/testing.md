---
title: "@actor-web/testing"
description: State-machine analysis helpers for machine-based actors.
---

# `@actor-web/testing`

Structural reachability helpers for the XState machines that drive
machine-based actors. They do not measure which transitions your tests execute.

```bash
pnpm add -D @actor-web/testing
```

## `analyzeStateMachine(machine)`

```ts
analyzeStateMachine(machine: AnyStateMachine): StateAnalysisResult
```

Counts states and follows explicit `on` targets from the initial state.
It does not execute guards or follow eventless `always`, delayed `after`,
or invoked actor completion transitions. It can miss reachable states or
count targets that no guard would allow at runtime.

## `analyzeStateMachineWithGraph(machine)`

```ts
analyzeStateMachineWithGraph(machine: AnyStateMachine): Promise<StateAnalysisResult>
```

Explores XState graph snapshots when `@xstate/graph` is installed; falls back
to static analysis if the graph module is unavailable or graph traversal
fails. A transient state crossed by `always` may not appear in the settled
snapshots the graph reports. Verify those transitions at runtime.

## `assertNoUnreachableStates(machine, machineName?)`

```ts
assertNoUnreachableStates(machine: AnyStateMachine, machineName?: string): void
```

Throws when the static analyzer reports unreachable states. Use it where the
static traversal models the machine adequately.

## `generateCoverageReport(machine, machineName?)`

```ts
generateCoverageReport(machine: AnyStateMachine, machineName?: string): string
```

Returns a human-readable static reachability report. The percentage is
reachable states divided by total states, not runtime transition coverage.

## `StateAnalysisResult`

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

- [State & machines](/concepts/state-and-machines)
