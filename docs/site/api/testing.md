---
title: "@actor-web/testing"
description: Collect emitted actor events, analyze XState reachability, and test Actor-Web host conformance.
---

# `@actor-web/testing`

Use this package for XState reachability analysis or for testing host behavior
against Actor-Web's conformance contracts. Those helpers are available from the
root entry in published `0.3.0` and in the checkout.

```bash
pnpm add -D @actor-web/testing@0.3.0
```

The XState helpers do not measure which transitions your tests execute. See the
[runnable reachability example](/guides/testing-actors#analyze-the-machine).

## `collectActorEvents(source, options?)`

In the **checkout**, import `collectActorEvents` from `@actor-web/testing` to
record live output from an actor's read model. Use `options.types` to select
event types. `events()` returns a fresh array of the events observed so far;
it does not replay earlier events or wait for in-flight work. `close()` stops
recording without closing the underlying read model. Subscribe before sending a
command, then wait for the outcome your test depends on before reading the
recording.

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

Explores XState graph snapshots using `@xstate/graph`, a package dependency.
Falls back to static analysis if the graph module cannot load or traversal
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

## Conformance helpers

| Contract | Public helpers |
| --- | --- |
| Agent execution | `listAgentExecutionConformanceFixtures`, `getAgentExecutionConformanceFixture`, `assertAgentExecutionConformanceFixture` |
| Agent session checkpoints | `getAgentSessionCheckpointConformanceFixture`, `assertAgentSessionCheckpointConformanceFixture` |
| Runtime host recovery | `getRuntimeHostRecoveryConformanceFixture`, `assertRuntimeHostRecoveryConformanceFixture` |
| Control plane | `listControlPlaneConformanceScenarios`, `getControlPlaneConformanceFixture`, `assertControlPlaneConformanceFixture` |
| Executable control plane | `runExecutableControlPlaneConformance(driver)` |

The fixture assertions validate the data you pass in; they do not run your
host. The executable control-plane runner calls your
`ExecutableControlPlaneConformanceDriver` to exercise a target and checks
the returned evidence for authorization, resume, duplicate suppression,
stale projections, and reconciliation. It does not provision a target.

## See also

- [State & machines](/concepts/state-and-machines)
