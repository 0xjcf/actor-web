import { collectLatticeRegistrations, collectLatticeSubscriptions } from '@actor-web/lattice';
import type { ActorToolExecutor } from '@actor-web/runtime';
import { defineBehavior } from '@actor-web/runtime';
import { startNode } from '@actor-web/runtime/browser';
import { actor, defineTopology, node, tool } from '@actor-web/runtime/topology';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertControlPlaneConformanceFixture,
  getControlPlaneConformanceFixture,
  listControlPlaneConformanceScenarios,
} from '../../packages/actor-core-testing/src/index.js';
import { describeFasCoordinationModes, summarizeLatticeActivation } from './fas-behaviors';
import { FAS_TOOL_NAMES, type FasTaskResult } from './fas-contract';
import {
  type FasAgentLoopExampleRuntime,
  type SubmitFasTaskInput,
  startFasAgentLoopExample,
} from './fas-example-runtime';
import { FAS_COORDINATOR_NODE, FAS_WORKER_NODE, fasAgentLoop } from './fas-topology';

const TEST_TASK: SubmitFasTaskInput = {
  taskId: 'task-1001',
  title: 'Implement deterministic FAS loop',
  prompt: 'Build a headless Actor-Web workflow loop with fake tools.',
};

function taskValue<T>(result: FasTaskResult<T>): T {
  if (!result.ok) throw new Error(`Unexpected task ID conflict: ${result.taskId}`);
  return result.value;
}

type AsyncProbeInput =
  | { readonly mode: 'delay'; readonly value: string }
  | { readonly mode: 'hang' };
type AsyncProbeResult = {
  readonly value: string;
  readonly signalProvided: boolean;
};
type AsyncProbeCommand =
  | { readonly type: 'RUN_ASYNC_TOOL'; readonly value: string }
  | { readonly type: 'RUN_HUNG_TOOL' }
  | { readonly type: 'PING' };
type AsyncProbeReply =
  | AsyncProbeResult
  | { readonly code: string | undefined }
  | { readonly pong: true };
type AsyncProbeTools = {
  readonly 'fas.async_probe': ActorToolExecutor<AsyncProbeInput, AsyncProbeResult>;
};

async function waitFor(
  predicate: () => boolean,
  message = 'Timed out waiting for condition'
): Promise<void> {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(message);
}

function createAsyncProbeBehavior() {
  return defineBehavior<AsyncProbeCommand, AsyncProbeReply>()
    .onMessage(async ({ message, tools }) => {
      const executeWithOptions = tools.execute as <TOutput, TInput>(
        name: string,
        input: TInput,
        options: { readonly timeoutMs: number }
      ) => Promise<TOutput>;

      if (message.type === 'PING') {
        return { reply: { pong: true } };
      }

      if (message.type === 'RUN_ASYNC_TOOL') {
        const result = await executeWithOptions<AsyncProbeResult, AsyncProbeInput>(
          'fas.async_probe',
          { mode: 'delay', value: message.value },
          { timeoutMs: 250 }
        );
        return { reply: result };
      }

      try {
        await executeWithOptions<AsyncProbeResult, AsyncProbeInput>(
          'fas.async_probe',
          { mode: 'hang' },
          { timeoutMs: 25 }
        );
      } catch (error) {
        return {
          reply: {
            code: (error as { readonly code?: string }).code,
          },
        };
      }

      throw new Error('Expected hung async probe tool to time out.');
    })
    .build();
}

describe('fas-agent-loop example', () => {
  let runtime: FasAgentLoopExampleRuntime | undefined;

  afterEach(async () => {
    if (runtime) {
      await runtime.stop();
      runtime = undefined;
    }
  });

  it('declares coordinator and worker topology with least-privilege agent tools', () => {
    expect(fasAgentLoop.actors.taskBoard.address).toBe(
      'actor://fas-coordinator-runtime/fas-task-board'
    );
    expect(fasAgentLoop.actors.taskBoard.gateway).toEqual({
      scope: { kind: 'taskBoard' },
    });
    expect(fasAgentLoop.actors.taskRun.resolveAddress(TEST_TASK)).toBe(
      'actor://fas-coordinator-runtime/fas-task-task-1001'
    );
    expect(fasAgentLoop.actors.plannerAgent.tools).toEqual([]);
    expect(fasAgentLoop.actors.implementerAgent.tools).toEqual(['codex.generate_patch']);
    expect(fasAgentLoop.actors.verifierAgent.tools).toEqual(['repo.diff', 'verification.run']);
    expect(fasAgentLoop.actors.reviewerAgent.tools).toEqual(['review.diff', 'memory.write']);
    expect(fasAgentLoop.supervisors.coordinatorWorkflow.children).toEqual([
      'supervisor',
      'taskBoard',
      'taskRun',
    ]);
  });

  it('points FAS consumers at the neutral control-plane conformance contract', () => {
    const fixture = getControlPlaneConformanceFixture();

    expect(assertControlPlaneConformanceFixture(fixture)).toEqual({ ok: true });
    expect(listControlPlaneConformanceScenarios().map((scenario) => scenario.name)).toEqual([
      'success',
      'rejection',
      'interruption_resume',
      'duplicate_suppression',
      'stale_projection',
      'operator_reconciliation',
    ]);
  });

  it('declares lattice coordination actors beside the orchestration baseline', () => {
    const registrations = collectLatticeRegistrations(fasAgentLoop);
    const dependencyById = Object.fromEntries(
      registrations.map((registration) => [registration.dependencyId, registration])
    );

    expect(fasAgentLoop.actors.workspace.address).toBe(
      'actor://fas-coordinator-runtime/fas-workspace-lattice'
    );
    expect(fasAgentLoop.supervisors.latticeEnvironment.children).toEqual([
      'workspace',
      'hybridCoordinator',
    ]);
    expect(fasAgentLoop.supervisors.latticeAgents.children).toEqual([
      'latticePlanner',
      'latticeImplementer',
      'latticeVerifier',
      'latticeReviewer',
    ]);
    expect(dependencyById['planner-observes-task-brief']).toMatchObject({
      actorKey: 'latticePlanner',
      lattice: 'workspace',
      mode: 'once',
      requires: [{ type: 'task.brief' }],
    });
    expect(dependencyById['implementer-observes-execution-plan']).toMatchObject({
      actorKey: 'latticeImplementer',
      lattice: 'workspace',
      mode: 'once',
      requires: [{ type: 'execution.plan' }],
    });
    expect(dependencyById['implementer-observes-review-findings']).toMatchObject({
      actorKey: 'latticeImplementer',
      lattice: 'workspace',
      mode: 'everyVersion',
      requires: [{ type: 'review.findings' }],
    });
    expect(dependencyById['verifier-observes-implementation-patch']).toMatchObject({
      actorKey: 'latticeVerifier',
      lattice: 'workspace',
      mode: 'everyVersion',
      requires: [{ type: 'implementation.patch' }],
    });
    expect(dependencyById['reviewer-observes-verification-result']).toMatchObject({
      actorKey: 'latticeReviewer',
      lattice: 'workspace',
      mode: 'everyVersion',
      requires: [{ type: 'verification.result' }],
    });
    expect(dependencyById['hybrid-coordinator-observes-review-approved']).toMatchObject({
      actorKey: 'hybridCoordinator',
      lattice: 'workspace',
      mode: 'once',
      requires: [{ type: 'review.approved' }],
    });
    expect(collectLatticeSubscriptions(fasAgentLoop)).toEqual([
      {
        from: 'workspace',
        to: 'latticePlanner',
        events: ['DEPENDENCY_SATISFIED', 'ACTIVATION_TIMED_OUT'],
      },
      {
        from: 'workspace',
        to: 'latticeImplementer',
        events: ['DEPENDENCY_SATISFIED', 'ACTIVATION_TIMED_OUT'],
      },
      {
        from: 'workspace',
        to: 'latticeVerifier',
        events: ['DEPENDENCY_SATISFIED', 'ACTIVATION_TIMED_OUT'],
      },
      {
        from: 'workspace',
        to: 'latticeReviewer',
        events: ['DEPENDENCY_SATISFIED', 'ACTIVATION_TIMED_OUT'],
      },
      {
        from: 'workspace',
        to: 'hybridCoordinator',
        events: ['DEPENDENCY_SATISFIED', 'ACTIVATION_TIMED_OUT'],
      },
    ]);
  });

  it('documents the three FAS coordination modes and the review rework loop', () => {
    const modes = describeFasCoordinationModes();

    expect(modes.map((mode) => mode.mode)).toEqual(['orchestration', 'lattice', 'hybrid']);
    expect(modes.find((mode) => mode.mode === 'orchestration')).toMatchObject({
      coordinator: 'Coordinator drives planner, implementer, verifier, and reviewer with ask/send.',
      activation: ['TASK_SUBMITTED', 'PLAN_CREATED', 'PATCH_CREATED', 'REVIEW_COMPLETED'],
    });
    expect(modes.find((mode) => mode.mode === 'lattice')).toMatchObject({
      coordinator: 'No direct agent wiring; agents observe workspace artifacts.',
      artifacts: [
        'task.brief',
        'execution.plan',
        'implementation.patch',
        'verification.result',
        'review.approved',
      ],
      rework: 'review.findings everyVersion reactivates the implementer.',
    });
    expect(modes.find((mode) => mode.mode === 'hybrid')).toMatchObject({
      coordinator:
        'Coordinator publishes task.brief, observes review.approved, and enforces budget.',
      activation: ['PUBLISH_ARTIFACT task.brief', 'DEPENDENCY_SATISFIED review.approved'],
    });

    expect(
      summarizeLatticeActivation('implementer', {
        type: 'DEPENDENCY_SATISFIED',
        activationId: 'activation:implementer-observes-review-findings:review.findings@2',
        dependencyId: 'implementer-observes-review-findings',
        actorKey: 'latticeImplementer',
        lattice: 'workspace',
        satisfactionKey: 'review.findings@2',
        artifacts: [
          {
            artifactId: 'artifact-review-findings-v2',
            type: 'review.findings',
            key: 'task-1001',
            version: 2,
            payload: { findings: ['narrow the patch'] },
            producer: 'latticeReviewer',
            publishedAt: 100,
            contentHash: 'hash-review-findings-v2',
          },
        ],
      })
    ).toEqual({
      activationId: 'activation:implementer-observes-review-findings:review.findings@2',
      artifactTypes: ['review.findings'],
      label: 'Review findings observed',
      role: 'implementer',
      satisfactionKey: 'review.findings@2',
    });
  });

  it('runs a deterministic FAS workflow through completion', async () => {
    runtime = await startFasAgentLoopExample();
    const topology = runtime.getRuntimeTopology();

    expect(topology).toMatchObject({
      coordinatorNode: FAS_COORDINATOR_NODE,
      workerNode: FAS_WORKER_NODE,
      workerPeer: {
        nodeAddress: FAS_WORKER_NODE,
        connected: true,
        fresh: true,
      },
      toolPorts: {
        supervisor: [],
        planner: [],
        implementer: ['codex.generate_patch'],
        verifier: ['repo.diff', 'verification.run'],
        reviewer: ['review.diff', 'memory.write'],
      },
    });
    expect(topology.gatewayUrl).toMatch(/^ws:\/\/127\.0\.0\.1:/);
    expect(topology.coordinatorTransportUrl).toMatch(/^ws:\/\/127\.0\.0\.1:/);
    expect(topology.workerTransportUrl).toMatch(/^ws:\/\/127\.0\.0\.1:/);

    const summary = taskValue(await runtime.runTaskToCompletion(TEST_TASK));

    expect(summary).toMatchObject({
      taskId: 'task-1001',
      phase: 'completed',
      activeAgent: 'reviewer',
    });
    expect(summary.plan?.steps).toContain('prepare patch');
    expect(summary.patch?.patchId).toBe('task-1001-patch-1');
    expect(summary.validation?.ok).toBe(true);
    expect(summary.review?.approved).toBe(true);
    expect(summary.timeline.map((entry) => entry.label)).toEqual([
      'Review approved',
      'Validation passed',
      'Patch created',
      'Plan created',
      'Task submitted',
    ]);
    expect(runtime.taskBoard.getSnapshot().context.completedCount).toBe(1);
    expect(runtime.tools.state.invocations.map((call) => call.tool)).toContain('memory.write');
  });

  it('shares one admission and execution for concurrent calls and reuses the completed result', async () => {
    runtime = await startFasAgentLoopExample();
    const admission = runtime.submitTask(TEST_TASK);
    const first = runtime.runTaskToCompletion(TEST_TASK);
    const duplicate = runtime.runTaskToCompletion({ ...TEST_TASK });

    await expect(
      runtime.runTaskToCompletion({ ...TEST_TASK, prompt: 'Different prompt under the same ID' })
    ).resolves.toEqual({ ok: false, code: 'TASK_ID_CONFLICT', taskId: TEST_TASK.taskId });

    const [admitted, result, repeated] = await Promise.all([admission, first, duplicate]);
    const task = taskValue(admitted);
    const summary = taskValue(result);
    expect(summary).toMatchObject({ ...TEST_TASK, phase: 'completed' });
    expect(task.getSnapshot().context.attempts).toBe(1);
    expect(repeated).toEqual(result);

    await expect(runtime.runTaskToCompletion(TEST_TASK)).resolves.toEqual(result);
    await expect(
      runtime.submitTask({ ...TEST_TASK, title: 'Different title under the same ID' })
    ).resolves.toEqual({ ok: false, code: 'TASK_ID_CONFLICT', taskId: TEST_TASK.taskId });
    expect(runtime.tools.state.invocations.map(({ tool }) => tool)).toEqual(FAS_TOOL_NAMES);
    expect(runtime.taskBoard.getSnapshot().context).toMatchObject({
      completedCount: 1,
      tasks: [summary],
    });
  });

  it('lets the task actor claim start once and stops a refused coordinator start before effects', async () => {
    runtime = await startFasAgentLoopExample();
    const task = taskValue(await runtime.submitTask(TEST_TASK));
    await expect(task.ask({ type: 'START_TASK' })).resolves.toMatchObject({ phase: 'planning' });
    await expect(task.ask({ type: 'START_TASK' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'INVALID_TRANSITION', state: 'planning' },
    });

    await expect(runtime.runTaskToCompletion(TEST_TASK)).rejects.toThrow(
      'INVALID_TRANSITION: START_TASK in planning'
    );
    await expect(task.ask({ type: 'GET_TASK' })).resolves.toMatchObject({
      ...TEST_TASK,
      phase: 'planning',
    });
    expect(runtime.tools.state.invocations).toHaveLength(0);
  });

  it('keeps a spawned actor responsive after a hung async tool times out', async () => {
    const asyncProbeActor = actor.withTools<AsyncProbeTools>()({
      id: 'fas-async-probe',
      node: 'worker',
      tools: ['fas.async_probe'] as const,
      behavior: createAsyncProbeBehavior,
    });
    const topology = defineTopology({
      nodes: {
        worker: node('fas-async-tool-worker'),
      },
      tools: [tool('fas.async_probe')],
      actors: {
        asyncProbe: asyncProbeActor,
      },
    });
    let delayedToolRan = false;
    let hungToolSignal: AbortSignal | undefined;
    let hungToolAborted = false;
    const asyncProbeTools: AsyncProbeTools = {
      'fas.async_probe': async (input, context) => {
        if (input.mode === 'delay') {
          await new Promise((resolve) => setTimeout(resolve, 5));
          delayedToolRan = true;
          return {
            value: `async:${input.value}`,
            signalProvided: context.signal instanceof AbortSignal,
          };
        }

        hungToolSignal = context.signal;
        context.signal.addEventListener('abort', () => {
          hungToolAborted = true;
        });
        return new Promise<AsyncProbeResult>(() => {});
      },
    };
    const worker = await startNode(topology, {
      node: 'worker',
      tools: asyncProbeTools,
    });

    try {
      const probe = worker.requireActor('asyncProbe');

      await expect(
        probe.ask<AsyncProbeReply>({ type: 'RUN_ASYNC_TOOL', value: 'fas' }, 500)
      ).resolves.toEqual({
        value: 'async:fas',
        signalProvided: true,
      });
      await expect(probe.ask<AsyncProbeReply>({ type: 'RUN_HUNG_TOOL' }, 500)).resolves.toEqual({
        code: 'ACTOR_TOOL_TIMEOUT',
      });
      await expect(probe.ask<AsyncProbeReply>({ type: 'PING' }, 500)).resolves.toEqual({
        pong: true,
      });
      expect(delayedToolRan).toBe(true);
      expect(hungToolSignal).toBeInstanceOf(AbortSignal);
      expect(hungToolAborted).toBe(true);
    } finally {
      await worker.stop();
    }
  });

  it('projects the task board through the coordinator gateway source', async () => {
    runtime = await startFasAgentLoopExample();
    const source = runtime.createTaskBoardSource();

    try {
      await waitFor(
        () => source.transportStatus().state === 'connected',
        'Expected task board source to connect through the coordinator gateway'
      );

      expect(source.address).toBe('actor://fas-coordinator-runtime/fas-task-board');
      await source.send({ type: 'SUBMIT_TASK', ...TEST_TASK });
      await waitFor(
        () => source.snapshot().context.activeTaskId === TEST_TASK.taskId,
        'Expected gateway source command to update the task board projection'
      );
      expect(source.snapshot().context.tasks).toHaveLength(1);

      const summary = taskValue(await runtime.runTaskToCompletion(TEST_TASK));
      await waitFor(
        () => source.snapshot().context.completedCount === 1,
        'Expected the completed task to reach the gateway projection'
      );

      await source.send({ type: 'SUBMIT_TASK', ...TEST_TASK });
      const conflictingInput = { ...TEST_TASK, title: 'Changed title' };
      await source.send({ type: 'SUBMIT_TASK', ...conflictingInput });
      await expect(
        runtime.taskBoard.ask({ type: 'SUBMIT_TASK', ...conflictingInput })
      ).resolves.toEqual({ ok: false, code: 'TASK_ID_CONFLICT', taskId: TEST_TASK.taskId });
      const projected = await runtime.taskBoard.ask({ type: 'GET_DASHBOARD' });
      expect(projected).toMatchObject({ completedCount: 1, tasks: [summary] });
      expect(source.snapshot().context).toMatchObject({ completedCount: 1, tasks: [summary] });
    } finally {
      source.close();
    }
  });

  it('closes owned gateway sources once during runtime teardown', async () => {
    runtime = await startFasAgentLoopExample();
    const manuallyClosedSource = runtime.createTaskBoardSource();
    const activeSource = runtime.createTaskBoardSource();
    const manuallyClosedSourceClose = vi.spyOn(manuallyClosedSource, 'close');
    const activeSourceClose = vi.spyOn(activeSource, 'close');

    await waitFor(
      () =>
        manuallyClosedSource.transportStatus().state === 'connected' &&
        activeSource.transportStatus().state === 'connected',
      'Expected owned task board sources to connect through the coordinator gateway'
    );

    manuallyClosedSource.close();
    await runtime.stop();
    runtime = undefined;

    expect(manuallyClosedSourceClose).toHaveBeenCalledTimes(1);
    expect(activeSourceClose).toHaveBeenCalledTimes(1);
  });

  it('routes validation failures back through implementation before completing', async () => {
    runtime = await startFasAgentLoopExample({
      tools: {
        validationResults: [
          {
            ok: false,
            command: 'pnpm test:examples',
            failures: ['expected retry after failing example test'],
          },
          {
            ok: true,
            command: 'pnpm test:examples',
            failures: [],
          },
        ],
      },
    });

    const summary = taskValue(await runtime.runTaskToCompletion(TEST_TASK));

    expect(summary.phase).toBe('completed');
    expect(summary.timeline.map((entry) => entry.label)).toContain('Validation failed');
    expect(summary.patch?.patchId).toBe('task-1001-patch-2');
  });

  it('routes review rejection back through implementation before completing', async () => {
    runtime = await startFasAgentLoopExample({
      tools: {
        reviewResults: [
          {
            approved: false,
            findings: ['reviewer requested a narrower patch'],
          },
          {
            approved: true,
            findings: [],
          },
        ],
      },
    });

    const summary = taskValue(await runtime.runTaskToCompletion(TEST_TASK));

    expect(summary.phase).toBe('completed');
    expect(summary.timeline.map((entry) => entry.label)).toContain('Review rejected');
    expect(summary.patch?.patchId).toBe('task-1001-patch-2');
    expect(
      runtime.tools.state.invocations.filter((call) => call.tool === 'codex.generate_patch')
    ).toHaveLength(2);
  });

  it('blocks the task when a deterministic tool fails unrecoverably', async () => {
    runtime = await startFasAgentLoopExample({
      tools: {
        failTool: 'verification.run',
      },
    });

    const summary = taskValue(await runtime.runTaskToCompletion(TEST_TASK));

    expect(summary.phase).toBe('blocked');
    expect(summary.timeline[0]).toMatchObject({
      label: 'Task blocked',
      agent: 'supervisor',
    });
    expect(runtime.taskBoard.getSnapshot().context.blockedCount).toBe(1);
    const calls = [...runtime.tools.state.invocations];
    await expect(runtime.runTaskToCompletion(TEST_TASK)).resolves.toEqual({
      ok: true,
      value: summary,
    });
    expect(runtime.tools.state.invocations).toEqual(calls);
  });

  it('keeps dynamic task actors isolated by task id', async () => {
    runtime = await startFasAgentLoopExample();

    await runtime.submitTask(TEST_TASK);
    await runtime.submitTask({
      taskId: 'task-2002',
      title: 'Verify isolated task actor',
      prompt: 'Run a second task without mutating the first task actor.',
    });

    const first = await runtime.getTask('task-1001');
    const second = await runtime.getTask('task-2002');

    expect(first?.address).toBe('actor://fas-coordinator-runtime/fas-task-task-1001');
    expect(second?.address).toBe('actor://fas-coordinator-runtime/fas-task-task-2002');
    expect(first?.getSnapshot().context.title).toBe('Implement deterministic FAS loop');
    expect(second?.getSnapshot().context.title).toBe('Verify isolated task actor');
    expect(runtime.taskBoard.getSnapshot().context.tasks).toHaveLength(2);
  });

  it('projects TaskBoardActor state through Ignite Element headless runtime', async () => {
    runtime = await startFasAgentLoopExample();
    const dashboard = runtime.createDashboard();
    const phases: string[] = [];
    const unsubscribe = dashboard.watchView((view) => {
      phases.push(view.phase);
    });

    try {
      expect(dashboard.getView()).toMatchObject({
        phase: 'idle',
        activeAgent: 'none',
        taskCount: 0,
      });

      await dashboard.execute('submitTask', TEST_TASK);
      const task = await runtime.getTask(TEST_TASK.taskId);
      expect(task?.getSnapshot().context).toMatchObject({ ...TEST_TASK, phase: 'submitted' });
      await waitFor(
        () => dashboard.getView().phase === 'submitted',
        'Expected Actor-Web source submission to reach Ignite dashboard view'
      );

      await dashboard.execute('runTask', TEST_TASK);
      await waitFor(
        () => dashboard.getView().phase === 'completed',
        'Expected completed task to project into Ignite dashboard view'
      );

      expect(dashboard.getView()).toMatchObject({
        activeTaskId: 'task-1001',
        phase: 'completed',
        activeAgent: 'reviewer',
        validationStatus: 'passed',
        reviewStatus: 'approved',
        completedCount: 1,
      });
      expect(phases).toContain('submitted');
      expect(phases).toContain('completed');

      const story = dashboard.record('fas dashboard evidence');
      try {
        await story.execute('submitTask', {
          taskId: 'task-story',
          title: 'Record deterministic story',
          prompt: 'Capture command, state, and view evidence.',
        });

        await waitFor(() => dashboard.getView().activeTaskId === 'task-story');
        expect(dashboard.getView().completedCount).toBe(1);
        expect(story.trace().some((entry) => entry.kind === 'command')).toBe(true);
        expect(story.trace().some((entry) => entry.kind === 'state')).toBe(true);
        expect(story.trace().some((entry) => entry.kind === 'view')).toBe(true);
      } finally {
        story.stop();
      }
    } finally {
      unsubscribe.unsubscribe();
    }
  });

  it('renders a thin Ignite Element dashboard over the headless FAS runtime', async () => {
    const {
      FAS_AGENT_LOOP_ELEMENT_NAME,
      fasAgentLoopElementReady,
      stopFasAgentLoopElementRuntime,
    } = await import('./fas-agent-loop-element');
    await fasAgentLoopElementReady;
    const element = document.createElement(FAS_AGENT_LOOP_ELEMENT_NAME);
    document.body.appendChild(element);

    try {
      await waitFor(
        () =>
          element.shadowRoot?.textContent?.includes('Headless-first agent workflow dashboard') ??
          false,
        'Expected FAS agent loop element to render'
      );

      expect(element.shadowRoot?.textContent).toContain('Phase');
      expect(element.shadowRoot?.textContent).toContain('idle');
      const submitButton = element.shadowRoot?.querySelector<HTMLButtonElement>('button');
      if (!submitButton) {
        throw new Error('Expected FAS agent loop submit button.');
      }

      submitButton.click();

      await waitFor(
        () => element.shadowRoot?.textContent?.includes('completed') ?? false,
        'Expected UI command to run the FAS agent loop'
      );

      expect(element.shadowRoot?.textContent).toContain('reviewer');
      expect(element.shadowRoot?.textContent).toContain('Review approved');
      expect(element.shadowRoot?.textContent).toContain('review.diff');

      const title = element.shadowRoot?.querySelector<HTMLInputElement>('[name="title"]');
      if (!title) throw new Error('Expected the task title input.');
      title.value = 'Changed title';
      element.shadowRoot?.querySelector<HTMLButtonElement>('button')?.click();
      await waitFor(
        () =>
          element.shadowRoot
            ?.querySelector('[role="alert"]')
            ?.textContent?.includes('Use a new ID.') ?? false,
        'Expected a conflicting task ID to be reported by the form'
      );
      expect(element.shadowRoot?.textContent).toContain('Review approved');
      expect(element.shadowRoot?.textContent).not.toContain('Changed title');
    } finally {
      element.remove();
      await stopFasAgentLoopElementRuntime();
    }
  });
});
