import type { ActorAddress } from '@actor-web/runtime';
import { type ActorSystem, defineBehavior } from '@actor-web/runtime/browser';
import {
  type Assignment,
  ok,
  type Result,
  type Role,
  refuse,
  type Version,
} from './definitions.js';
import type { StageFact, TaskRevision } from './stages.js';

export type StageSession = { role: Role; definition: Version; sessionAddress: ActorAddress };
export type StageRecord = StageSession & { fact: StageFact };
export type StageProgress = TaskRevision &
  StageSession &
  (
    | { status: 'running' }
    | { status: 'completed'; fact: StageFact }
    | { status: 'refused'; reason: string }
  );

export function stageSessions(
  system: ActorSystem,
  { team, task }: Assignment,
  runId: string,
  observe: (event: StageProgress) => void,
  pace?: (role: Role, task: TaskRevision) => Promise<void>,
  recovery?: { records: StageRecord[]; reviewSessions: number; onReviewSpawn(): void }
) {
  const identity = { taskId: task.id, taskRevision: task.revision };
  const records: StageRecord[] = structuredClone(recovery?.records ?? []);
  let reviewSessions = recovery?.reviewSessions ?? 0;

  // Host-side only. Each spawn captures its own identity and accepts exactly one invocation.
  async function run<T>(
    { role, dispatchId }: { role: Role; dispatchId: string },
    work: (sessionId: string) => Result<T> | Promise<Result<T>>,
    timeout = 2_000,
    teamStopped?: AbortSignal
  ) {
    const sessionId = `${runId}-${role}`;
    let finish: (result: Result<T>) => void;
    const completed = new Promise<Result<T>>((resolve) => {
      finish = resolve;
    });
    let closed = false;
    let stopped = false;
    function close(result: Result<T>) {
      if (closed) return;
      closed = true;
      finish(result);
    }
    async function perform() {
      try {
        if (closed) return;
        if (pace) await pace(role, { ...identity });
        if (!closed) close(await work(sessionId));
      } catch {
        close(refuse('STAGE_FAILED'));
      }
    }
    const behavior = defineBehavior<{ type: 'RUN_STAGE'; dispatchId: string }>()
      .withContext({ used: false })
      .on({
        RUN_STAGE({ context, message }) {
          if (context.used || closed || dispatchId !== message.dispatchId) {
            return { reply: refuse('INVALID_STAGE_RUN') };
          }
          return { context: { used: true }, reply: ok('accepted') };
        },
      })
      .onStop(() => {
        stopped = true;
        close(refuse('STAGE_STOPPED'));
      });
    const session = await system.spawn(behavior, {
      id: sessionId,
      supervision: { strategy: 'stop' },
    });
    const timer = setTimeout(() => close(refuse('STAGE_TIMEOUT')), timeout);
    const abort = () => close(refuse('TEAM_NOT_FOUND'));
    teamStopped?.addEventListener('abort', abort, { once: true });
    try {
      if (role === 'review') {
        reviewSessions++;
        recovery?.onReviewSpawn();
      }
      const { id, revision } = team[role];
      const stage = { role, definition: { id, revision }, sessionAddress: session.address };
      if (teamStopped?.aborted) return { stage, result: refuse('TEAM_NOT_FOUND') };
      observe({ ...identity, ...stage, status: 'running' });
      const admission = await session
        .ask({ type: 'RUN_STAGE', dispatchId }, timeout)
        .catch((error: unknown) => {
          // No local reply was accepted. This says nothing about external work or receipts.
          if (error instanceof Error && error.name === 'AskPatternTimeout')
            return refuse('STAGE_TIMEOUT');
          throw error;
        });
      if (!admission.ok) return { stage, result: admission };
      // The actor owns the one-shot admission. The host invokes the authorized effect
      // outside that turn; timeout/stop may settle completed even if the effect hangs.
      void perform();
      return { stage, result: await completed };
    } finally {
      teamStopped?.removeEventListener('abort', abort);
      clearTimeout(timer);
      if (!stopped) await session.stop();
    }
  }

  function settle<F extends StageFact>(stage: StageSession, result: Result<F>): Result<F> {
    if (result.ok) {
      records.push({ ...stage, fact: result.value });
      observe({ ...identity, ...stage, status: 'completed', fact: result.value });
    } else {
      observe({ ...identity, ...stage, status: 'refused', reason: result.reason });
    }
    return result;
  }

  const snapshot = () => ({
    reviewSessions,
    documented: records.some((stage) => stage.fact.kind === 'document'),
  });
  const readRecords = () => structuredClone(records);
  return { run, settle, readRecords, snapshot };
}

export type StageSessions = ReturnType<typeof stageSessions>;
