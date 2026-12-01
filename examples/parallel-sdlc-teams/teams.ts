import type { ActorAddress, ActorRequest } from '@actor-web/runtime';
import { type ActorSystem, defineBehavior, startRuntime } from '@actor-web/runtime/browser';
import { actor, defineTopology, node } from '@actor-web/runtime/topology';
import {
  type Assignment,
  DefinitionRegistry,
  ok,
  type Result,
  type Role,
  type Roster,
  refuse,
  type WorkItem,
} from './definitions.js';
import { type StageProgress, stageSessions } from './stage-sessions.js';
import { type ReviewAdvisor, scriptedReview, type TaskRevision } from './stages.js';
import type { StorefrontOptions } from './storefront.js';
import { taskCheckBehavior } from './task-check.js';
import { type CheckTarget, type PendingAttempt, validTarget } from './team-attempt.js';
import { teamDriver } from './team-driver.js';
import { type TeamReport, teamBehavior, teamNode } from './team-protocol.js';
import type { TeamCheckpoint, TeamRecovery } from './team-recovery.js';

export type { StageProgress } from './stage-sessions.js';

type StageObserver = (progress: StageProgress) => void;
type AllocateTeam = { type: 'ALLOCATE_TEAM'; task: WorkItem; roster: Roster };
export type AllocatedTeam = { address: ActorAddress; assignment: Assignment };
type TeamOptions = {
  storefront?: StorefrontOptions;
  recovery?: (taskId: string) => TeamRecovery;
  registry?: DefinitionRegistry;
  review?: ReviewAdvisor;
  observeStage?: StageObserver;
  // For a readable presentation and for measuring overlap; never supplies stage facts.
  paceStage?: (role: Role, task: TaskRevision) => Promise<void>;
};

export async function startTeams({
  storefront,
  registry = new DefinitionRegistry(),
  review = scriptedReview,
  observeStage,
  paceStage,
  recovery,
}: TeamOptions = {}) {
  const admittedTasks = new Set<string>();
  const readyTeams = new Map<ActorAddress, ReturnType<typeof teamDriver>>();
  const reportStage: StageObserver = (progress) => {
    if (!observeStage) return;
    void Promise.resolve()
      .then(() => observeStage(structuredClone(progress)))
      .catch(() => console.error('SDLC stage observation failed.'));
  };
  async function spawnLane(
    assignment: Assignment,
    runId: string,
    port?: TeamRecovery,
    saved?: TeamCheckpoint,
    attempt?: PendingAttempt
  ) {
    const sessions = stageSessions(
      system,
      assignment,
      runId,
      reportStage,
      paceStage,
      port && {
        records: saved?.records ?? [],
        reviewSessions: saved?.reviewSessions ?? 0,
        onReviewSpawn: () => port.spawned(),
      }
    );
    const capability = crypto.randomUUID(); // fresh per incarnation, never projected or checkpointed
    const life = new AbortController();
    const ref = await system.spawn(
      teamBehavior(assignment, runId, sessions, capability, !!storefront, port, attempt).onStop(
        () => life.abort()
      ),
      { id: runId, supervision: { strategy: 'stop' } }
    );
    return teamDriver(
      system,
      ref,
      assignment,
      runId,
      capability,
      life.signal,
      sessions,
      review,
      storefront
    );
  }
  const orchestrator = defineBehavior<
    ActorRequest<AllocateTeam, Result<AllocatedTeam>>
  >().onMessage(async ({ message }) => {
    if (message?.type !== 'ALLOCATE_TEAM') return { reply: refuse('UNKNOWN_COMMAND') };
    const assignment = registry.pin(message.task, message.roster);
    if (!assignment.ok) return { reply: assignment };
    const { task } = assignment.value;
    if (admittedTasks.has(task.id)) return { reply: refuse('TASK_ALREADY_ASSIGNED') };
    const lane = await spawnLane(assignment.value, crypto.randomUUID(), recovery?.(task.id));
    admittedTasks.add(task.id);
    readyTeams.set(lane.address, lane);
    return { reply: ok({ address: lane.address, assignment: structuredClone(assignment.value) }) };
  });
  const topology = defineTopology({
    nodes: { local: node(teamNode) },
    actors: { orchestrator: actor({ id: 'orchestrator', node: 'local', behavior: orchestrator }) },
  });
  const runtime = await startRuntime(topology);
  const local = runtime.nodes.local;
  if (!local) {
    await runtime.stop();
    throw new Error('The SDLC node did not start');
  }
  const system: ActorSystem = local.system;
  const allocator = runtime.actors.orchestrator;
  return {
    registry,
    system, // Trusted host access for this local demo and for directory inspection in tests.
    allocateTeam: (task: WorkItem, roster: Roster) =>
      allocator.ask({ type: 'ALLOCATE_TEAM', task, roster }),
    async restoreAttempt(saved: TeamCheckpoint, port: TeamRecovery) {
      const { assignment, pending, decision } = saved;
      const id = pending.execute.trace.teamId;
      const phase = decision === 'awaitingReceipt' ? 'unknown' : decision;
      const owner = await system.spawn(taskCheckBehavior(pending.execute.binding, phase), {
        id: `${id}-task-check`,
      });
      try {
        const restored = { ...structuredClone(pending), ownerAddress: owner.address };
        const lane = await spawnLane(assignment, id, port, saved, restored);
        admittedTasks.add(assignment.task.id);
        return lane.connect(restored);
      } catch (error) {
        await owner.stop();
        throw error;
      }
    },
    async beginAttempt(address: ActorAddress, target: CheckTarget, injectWrongCandidate = false) {
      if (!validTarget(target)) return refuse('INVALID_CHECK_TARGET');
      const lane = readyTeams.get(address);
      if (!lane) return refuse('NOT_A_READY_TEAM');
      readyTeams.delete(address);
      let connected = false;
      try {
        const opened = await lane.drive({
          type: 'BEGIN_ATTEMPT',
          target: structuredClone(target),
          injectWrongCandidate,
        });
        if (!opened.ok) return opened;
        if (opened.value.phase !== 'opened') return refuse('UNEXPECTED_TEAM_OUTCOME');
        const attempt = lane.connect(opened.value.attempt);
        connected = true;
        return ok(attempt);
      } finally {
        if (!connected) await lane.stop();
      }
    },
    async runTeam(
      address: ActorAddress,
      injectWrongCandidate = false
    ): Promise<Result<TeamReport>> {
      const lane = readyTeams.get(address);
      if (!lane) return refuse('NOT_A_READY_TEAM');
      readyTeams.delete(address);
      try {
        const result = await lane.drive(
          { type: 'RUN_TEAM', injectWrongCandidate },
          storefront ? 90_000 : 15_000
        );
        if (!result.ok) return result;
        return result.value.phase === 'reported'
          ? ok(result.value.report)
          : refuse('UNEXPECTED_TEAM_OUTCOME');
      } finally {
        await lane.stop();
      }
    },
    stop() {
      readyTeams.clear();
      return runtime.stop();
    },
  };
}
