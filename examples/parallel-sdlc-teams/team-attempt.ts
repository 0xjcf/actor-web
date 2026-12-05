import type { ActorSystem, TypedActorAddress } from '@actor-web/runtime';
import { type ExecuteCheck, pinCandidate } from './check-protocol.js';
import { ok, type Result, refuse, type Task } from './definitions.js';
import type { StageSession } from './stage-sessions.js';
import type { Candidate } from './stages.js';
import { type CheckBinding, type TaskCheckCommand, taskCheckBehavior } from './task-check.js';

export type CheckTarget = Pick<CheckBinding, 'workspaceId' | 'executorId' | 'executorGeneration'>;
export type OpenAttempt = {
  ownerAddress: TypedActorAddress<CheckBinding, TaskCheckCommand>;
  candidate: Candidate;
  execute: ExecuteCheck;
};
export type PendingAttempt = OpenAttempt & { test: StageSession };

export function validTarget(target: CheckTarget): boolean {
  return (
    typeof target?.workspaceId === 'string' &&
    !!target.workspaceId.trim() &&
    typeof target.executorId === 'string' &&
    !!target.executorId.trim() &&
    Number.isSafeInteger(target.executorGeneration) &&
    target.executorGeneration > 0
  );
}

export async function prepareAttempt(
  teamId: string,
  testSessionId: string,
  task: Task,
  candidate: Candidate,
  { workspaceId, executorId, executorGeneration }: CheckTarget
): Promise<Result<ExecuteCheck>> {
  const binding: CheckBinding = {
    ...(await pinCandidate(workspaceId, new TextEncoder().encode(candidate.label))),
    taskId: task.id,
    taskRevision: task.revision,
    checkId: 'expected-label',
    attemptId: crypto.randomUUID(),
    executorId,
    executorGeneration,
  };
  return ok({
    type: 'EXECUTE_CHECK',
    binding,
    trace: { teamId, testSessionId },
    expectedLabel: task.expectedLabel,
  });
}

// Host port: transfer ownership only once Team has accepted and checkpointed the attempt.
export async function openAttempt<T>(
  system: ActorSystem,
  execute: ExecuteCheck,
  accept: (ownerAddress: OpenAttempt['ownerAddress']) => Promise<Result<T>>
): Promise<Result<T>> {
  const owner = await system.spawn(taskCheckBehavior(execute.binding), {
    id: `${execute.trace.teamId}-task-check`,
    supervision: { strategy: 'stop' },
  });
  let retained = false;
  try {
    const decision = await owner.ask({ type: 'DISPATCH_CHECK' });
    if (!('value' in decision) || decision.value !== 'awaitingReceipt') {
      return refuse('CHECK_NOT_DISPATCHED');
    }
    const accepted = await accept(owner.address);
    retained = accepted.ok;
    return accepted;
  } finally {
    if (!retained) await owner.stop();
  }
}
