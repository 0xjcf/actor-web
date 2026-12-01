import type { ActorAddress, ask } from '@actor-web/runtime';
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

  function forTurn(askChild: typeof ask) {
    async function run<T>(
      role: Role,
      work: (sessionId: string) => T | Promise<T>,
      timeout = 2_000
    ) {
      const behavior = defineBehavior<{ type: 'RUN_STAGE' }>()
        .withContext({ used: false })
        .onMessages({
          async RUN_STAGE({ context, actor }) {
            if (context.used) {
              return { reply: refuse('INVALID_STAGE_RUN') };
            }
            try {
              if (pace) await pace(role, { ...identity });
              return { context: { used: true }, reply: ok(await work(actor.id)) };
            } catch {
              return { context: { used: true }, reply: refuse('STAGE_FAILED') };
            }
          },
        });
      const session = await system.spawn(behavior, {
        id: `${runId}-${role}`,
        supervision: { strategy: 'stop' },
      });
      try {
        if (role === 'review') {
          reviewSessions++;
          recovery?.onReviewSpawn();
        }
        const { id, revision } = team[role];
        const stage = { role, definition: { id, revision }, sessionAddress: session.address };
        observe({ ...identity, ...stage, status: 'running' });
        const result = await askChild(session, { type: 'RUN_STAGE' }, timeout).catch(
          (error: unknown) => {
            // No local reply was accepted. This says nothing about external work or receipts.
            if (error instanceof Error && error.name === 'AskPatternTimeout')
              return refuse('STAGE_TIMEOUT');
            throw error;
          }
        );
        return { stage, result };
      } finally {
        await session.stop();
      }
    }

    async function step<T, F extends StageFact>(
      role: F['kind'],
      work: () => T | Promise<T>,
      accept: (value: T) => Result<F>,
      timeout?: number
    ) {
      const { stage, result } = await run(role, work, timeout);
      return settle(stage, result.ok ? accept(result.value) : result);
    }
    return { run, step, settle, ask: askChild };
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
  return { forTurn, readRecords, snapshot };
}

export type StageTurn = ReturnType<ReturnType<typeof stageSessions>['forTurn']>;
