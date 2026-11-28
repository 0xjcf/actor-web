import type {
  ActorRef,
  ActorTransitionErrorValue,
  ClosableSource,
  StartedNode,
} from '@actor-web/runtime/browser';
import {
  type FasPatch,
  type FasPlan,
  type FasReviewResult,
  type FasTaskBoardCommand,
  type FasTaskBoardContext,
  type FasTaskCommand,
  type FasTaskContext,
  type FasTaskEvent,
  type FasTaskResult,
  type FasTaskSummary,
  type FasToolInvocation,
  type FasValidationResult,
  fasTaskIdConflict,
  type ImplementerAgentCommand,
  type PlannerAgentCommand,
  type ReviewerAgentCommand,
  type SubmitFasTaskInput,
  sameFasTaskInput,
  taskContextToSummary,
  type VerifierAgentCommand,
} from './fas-contract';
import { createFasTaskDashboard } from './fas-dashboard';
import type { fasOrchestration } from './fas-orchestration-topology';

export type { SubmitFasTaskInput } from './fas-contract';

async function transitionTask(
  task: TaskRunRef,
  command: Exclude<FasTaskCommand, { type: 'GET_TASK' }>
): Promise<void> {
  const result = await task.ask<FasTaskSummary | ActorTransitionErrorValue>(command, 500);
  if ('ok' in result && !result.ok) {
    throw new Error(`${result.error.code}: ${command.type} in ${result.error.state}`);
  }
}

type TaskRunRef = ActorRef<FasTaskContext, FasTaskCommand>;
type FasStartedNode = StartedNode<typeof fasOrchestration>;
type FasTaskBoardSource = ClosableSource<FasTaskBoardContext, FasTaskBoardCommand, FasTaskEvent>;

interface TaskRunEntry {
  readonly input: SubmitFasTaskInput;
  readonly admission: Promise<FasTaskResult<TaskRunRef>>;
  completion?: Promise<FasTaskResult<FasTaskSummary>>;
}

export interface FasAgentPorts {
  readonly planner: ActorRef<unknown, PlannerAgentCommand>;
  readonly implementer: ActorRef<unknown, ImplementerAgentCommand>;
  readonly verifier: ActorRef<unknown, VerifierAgentCommand>;
  readonly reviewer: ActorRef<unknown, ReviewerAgentCommand>;
}

interface FasTaskLoopHost {
  readonly coordinator: FasStartedNode;
  readonly worker: FasStartedNode;
  readonly agents: FasAgentPorts;
  createTaskBoardSource(): FasTaskBoardSource;
  stop(): Promise<void>;
}

interface PatchAgentReply {
  readonly patch: FasPatch;
  readonly toolCall: FasToolInvocation;
}

interface ValidationAgentReply {
  readonly result: FasValidationResult;
  readonly toolCall: FasToolInvocation;
}

interface ReviewAgentReply {
  readonly result: FasReviewResult;
  readonly toolCall: FasToolInvocation;
}

async function flush(nodes: {
  readonly coordinator: FasStartedNode;
  readonly worker: FasStartedNode;
}): Promise<void> {
  await nodes.coordinator.system.flush();
  await nodes.worker.system.flush();
}

async function upsertBoard(
  nodes: {
    readonly coordinator: FasStartedNode;
    readonly worker: FasStartedNode;
  },
  task: TaskRunRef
): Promise<FasTaskSummary> {
  const summary = taskContextToSummary(task.getSnapshot().context);
  await nodes.coordinator.requireActor('taskBoard').ask(
    {
      type: 'UPSERT_TASK_SUMMARY',
      task: summary,
    },
    500
  );
  await flush(nodes);
  return summary;
}

export function createFasTaskLoop(host: FasTaskLoopHost) {
  const { coordinator, agents } = host;
  const nodes = host;
  const taskBoard = coordinator.requireActor('taskBoard');
  const taskRuns = new Map<string, TaskRunEntry>();
  const taskBoardSources = new Set<FasTaskBoardSource>();
  const createTrackedTaskBoardSource = (): FasTaskBoardSource => {
    const source = host.createTaskBoardSource();
    let closed = false;
    const trackedSource: FasTaskBoardSource = {
      ...source,
      close() {
        if (closed) {
          return;
        }
        closed = true;
        taskBoardSources.delete(trackedSource);
        source.close();
      },
    };
    taskBoardSources.add(trackedSource);
    return trackedSource;
  };

  const admitTask = async (input: SubmitFasTaskInput): Promise<FasTaskResult<TaskRunRef>> => {
    const submitted = await taskBoard.ask<FasTaskResult<FasTaskSummary>>(
      { type: 'SUBMIT_TASK', ...input },
      500
    );
    if (!submitted.ok) {
      return submitted;
    }

    const taskRun = await coordinator.actors.taskRun.instance(input);
    if (!sameFasTaskInput(taskRun.getSnapshot().context, input)) {
      return fasTaskIdConflict(input.taskId);
    }

    await coordinator.requireActor('supervisor').ask(
      {
        type: 'TASK_SUBMITTED',
        taskId: input.taskId,
      },
      500
    );
    return { ok: true, value: taskRun };
  };

  const reserveTask = (input: SubmitFasTaskInput): FasTaskResult<TaskRunEntry> => {
    const existing = taskRuns.get(input.taskId);
    if (existing) {
      return sameFasTaskInput(existing.input, input)
        ? { ok: true, value: existing }
        : fasTaskIdConflict(input.taskId);
    }

    const taskInput = { ...input };
    const admission = Promise.resolve()
      .then(() => admitTask(taskInput))
      .then(
        (result) => {
          if (!result.ok) taskRuns.delete(taskInput.taskId);
          return result;
        },
        (error: unknown) => {
          taskRuns.delete(taskInput.taskId);
          throw error;
        }
      );
    const entry: TaskRunEntry = { input: taskInput, admission };
    taskRuns.set(taskInput.taskId, entry);
    return { ok: true, value: entry };
  };

  const submitTask = async (input: SubmitFasTaskInput): Promise<FasTaskResult<TaskRunRef>> => {
    const reserved = reserveTask(input);
    return reserved.ok ? reserved.value.admission : reserved;
  };

  const executeTask = async (taskRun: TaskRunRef): Promise<FasTaskSummary> => {
    const context = taskRun.getSnapshot().context;
    const { taskId, title, prompt, phase } = context;
    if (phase === 'completed' || phase === 'blocked') {
      return taskContextToSummary(context);
    }

    // Claim the run before calling any specialists. A refused claim must not block its owner.
    await transitionTask(taskRun, { type: 'START_TASK' });

    try {
      const { plan } = await agents.planner.ask<{ plan: FasPlan }>(
        {
          type: 'PLAN_TASK',
          taskId,
          title,
          prompt,
        },
        500
      );
      await transitionTask(taskRun, { type: 'REQUEST_PLAN', plan });
      await upsertBoard(nodes, taskRun);

      for (let attempt = taskRun.getSnapshot().context.attempts + 1; attempt <= 3; attempt += 1) {
        const implementation = await agents.implementer.ask<PatchAgentReply>(
          {
            type: 'IMPLEMENT_TASK',
            taskId,
            plan,
            attempt,
          },
          500
        );
        await transitionTask(taskRun, {
          type: 'REQUEST_IMPLEMENTATION',
          patch: implementation.patch,
          toolCall: implementation.toolCall,
        });
        await upsertBoard(nodes, taskRun);

        const verification = await agents.verifier.ask<ValidationAgentReply>(
          {
            type: 'VERIFY_TASK',
            taskId,
            patch: implementation.patch,
          },
          500
        );
        await transitionTask(taskRun, {
          type: 'REQUEST_VALIDATION',
          result: verification.result,
          toolCall: verification.toolCall,
        });
        await upsertBoard(nodes, taskRun);

        if (!verification.result.ok) {
          continue;
        }

        const review = await agents.reviewer.ask<ReviewAgentReply>(
          {
            type: 'REVIEW_TASK',
            taskId,
            patch: implementation.patch,
            validation: verification.result,
          },
          500
        );
        await transitionTask(taskRun, {
          type: 'REQUEST_REVIEW',
          result: review.result,
          toolCall: review.toolCall,
        });
        const summary = await upsertBoard(nodes, taskRun);
        if (summary.phase === 'completed') {
          return summary;
        }
      }

      await transitionTask(taskRun, {
        type: 'BLOCK_TASK',
        reason: 'Workflow reached its retry limit.',
      });
      return upsertBoard(nodes, taskRun);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown deterministic tool failure';
      try {
        await transitionTask(taskRun, { type: 'BLOCK_TASK', reason });
        return upsertBoard(nodes, taskRun);
      } catch {
        throw error;
      }
    }
  };

  const runTaskToCompletion = async (
    input: SubmitFasTaskInput
  ): Promise<FasTaskResult<FasTaskSummary>> => {
    const reserved = reserveTask(input);
    if (!reserved.ok) return reserved;

    const entry = reserved.value;
    entry.completion ??= entry.admission
      .then(async (admitted): Promise<FasTaskResult<FasTaskSummary>> => {
        return admitted.ok ? { ok: true, value: await executeTask(admitted.value) } : admitted;
      })
      .finally(() => {
        delete entry.completion;
      });
    return entry.completion;
  };

  return {
    taskBoard,
    submitTask,
    runTaskToCompletion,
    getTask: async (taskId: string) => {
      const admitted = await taskRuns.get(taskId)?.admission;
      return admitted?.ok ? admitted.value : undefined;
    },
    createTaskBoardSource: createTrackedTaskBoardSource,
    createDashboard: () => {
      const source = createTrackedTaskBoardSource();
      return createFasTaskDashboard(source, {
        async submitTask(input) {
          const admitted = await submitTask(input);
          return admitted.ok
            ? { ok: true, value: taskContextToSummary(admitted.value.getSnapshot().context) }
            : admitted;
        },
        runTask: runTaskToCompletion,
      });
    },
    stop: async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (const source of Array.from(taskBoardSources)) {
        source.close();
      }
      taskBoardSources.clear();
      await host.stop();
    },
  };
}
