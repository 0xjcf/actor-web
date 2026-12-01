import type { ActorAddress, ActorRef, ActorRequest } from '@actor-web/runtime';
import { type ActorSystem, defineBehavior, startRuntime } from '@actor-web/runtime/browser';
import { actor, defineTopology, node } from '@actor-web/runtime/topology';
import { type ReviewHandoff, reviewHandoff } from './check-protocol.js';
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
import {
  type StageProgress,
  type StageRecord,
  type StageTurn,
  stageSessions,
} from './stage-sessions.js';
import {
  acceptCheck,
  acceptReview,
  buildLabel,
  type Candidate,
  type Check,
  checkLabel,
  documentLabel,
  planLabel,
  type ReviewAdvisor,
  scriptedReview,
  type TaskRevision,
} from './stages.js';
import { runStorefront, type StorefrontOptions } from './storefront.js';
import { type ReceiptSignal, taskCheckBehavior } from './task-check.js';
import {
  type CheckTarget,
  type OpenAttempt,
  openAttempt,
  type PendingAttempt,
  validTarget,
} from './team-attempt.js';
import type { TeamCheckpoint, TeamRecovery } from './team-recovery.js';

export type { StageProgress } from './stage-sessions.js';

type StageObserver = (progress: StageProgress) => void;
type TeamReport = TaskRevision & { stages: StageRecord[] };
type RunTeam = { type: 'RUN_TEAM'; injectWrongCandidate: boolean };
type BeginAttempt = { type: 'BEGIN_ATTEMPT'; target: CheckTarget; injectWrongCandidate: boolean };
type Delivery =
  | { phase: 'unknown' }
  | { phase: 'reviewPending'; handoffId: string }
  | { phase: 'documented'; handoffId: string; report: TeamReport };
type AllocateTeam = { type: 'ALLOCATE_TEAM'; task: WorkItem; roster: Roster };
export type AllocatedTeam = { address: ActorAddress; assignment: Assignment };
type TeamCommand =
  | ActorRequest<RunTeam, Result<TeamReport>>
  | ActorRequest<BeginAttempt, Result<OpenAttempt>>
  | ActorRequest<ReceiptSignal | ReviewHandoff, Result<Delivery>>;
type TeamRef = ActorRef<unknown, TeamCommand>;

type TeamOptions = {
  storefront?: StorefrontOptions;
  recovery?: (taskId: string) => TeamRecovery;
  registry?: DefinitionRegistry;
  review?: ReviewAdvisor;
  observeStage?: StageObserver;
  // For a readable presentation and for measuring overlap; never supplies stage facts.
  paceStage?: (role: Role, task: TaskRevision) => Promise<void>;
};

function teamBehavior(
  system: ActorSystem,
  assignment: Assignment,
  runId: string,
  review: ReviewAdvisor,
  sessions: ReturnType<typeof stageSessions>,
  recovery?: TeamRecovery,
  restored?: PendingAttempt,
  storefront?: StorefrontOptions
) {
  const { task, team } = assignment;
  const identity: TaskRevision = { taskId: task.id, taskRevision: task.revision };
  const { readRecords } = sessions;
  const finish = <T>(reply: Result<T>) => ({ context: { used: true, pending: null }, reply });

  async function reviewAndDocument(
    { step }: StageTurn,
    candidate: Candidate,
    check: Check
  ): Promise<Result<TeamReport>> {
    const reviewer = team.review;
    const reviewed = await step(
      'review',
      () =>
        review(
          structuredClone({
            definition: reviewer,
            taskRequest: task.request,
            evidence: {
              check,
              ...(reviewer.evidenceGrants.includes('read_candidate') ? { candidate } : {}),
            },
          })
        ),
      (receipt) => acceptReview(candidate, receipt)
    );
    if (!reviewed.ok) return reviewed;
    const documented = await step('document', () => documentLabel(candidate, reviewed.value), ok);
    return documented.ok ? ok({ ...identity, stages: readRecords() }) : documented;
  }

  async function resume(turn: StageTurn, pending: PendingAttempt, handoff: ReviewHandoff) {
    const { candidate } = pending;
    const check: Check = {
      ...identity,
      candidateId: candidate.candidateId,
      kind: 'test',
      passed: true,
    };
    turn.settle(pending.test, ok(check));
    const report = await reviewAndDocument(turn, candidate, check);
    recovery?.finish(readRecords());
    return finish(
      report.ok
        ? ok({
            phase: 'documented',
            handoffId: handoff.handoffId,
            report: report.value,
          } satisfies Delivery)
        : report
    );
  }

  return defineBehavior<TeamCommand>()
    .withContext<{ used: boolean; pending: PendingAttempt | null }>({
      used: !!restored,
      pending: restored ?? null,
    })
    .onMessage(async ({ message, context, ask }) => {
      const turn = sessions.forTurn(ask);
      const { step } = turn;
      if (message?.type === 'START_REVIEW' && recovery) {
        if (!context.pending || !recovery.claim(message))
          return { reply: refuse('NO_PENDING_HANDOFF') };
        return resume(turn, context.pending, message);
      }
      if (message?.type === 'HOST_RECEIPT' || message?.type === 'RECEIPT_TIMEOUT') {
        const pending = context.pending;
        if (!pending) return { reply: refuse('NO_PENDING_CHECK') };
        const owner = await system.lookup(pending.ownerAddress);
        if (!owner) return { reply: refuse('OWNER_UNAVAILABLE') };
        const signal: ReceiptSignal = message;
        const decision = await ask(owner, signal);
        if (!('value' in decision)) return { reply: refuse(decision.error.code) };
        if (decision.value === 'unknown') {
          recovery?.decide('unknown', null);
          return { reply: ok({ phase: 'unknown' } satisfies Delivery) };
        }
        if (decision.value === 'checkFailed') {
          const failure = refuse('CHECK_FAILED');
          recovery?.decide('checkFailed', null);
          turn.settle(pending.test, failure);
          return finish(failure);
        }
        // Never accept a caller-supplied START_REVIEW. Derive it from this owner's reply.
        const handoff = reviewHandoff(decision, pending.execute.trace);
        if (!handoff.ok) return { reply: handoff };
        if (recovery) {
          recovery.decide('reviewReady', handoff.value);
          return {
            reply: ok({
              phase: 'reviewPending',
              handoffId: handoff.value.handoffId,
            } satisfies Delivery),
          };
        }
        return resume(turn, pending, handoff.value);
      }
      if (
        (message?.type !== 'RUN_TEAM' && message?.type !== 'BEGIN_ATTEMPT') ||
        typeof message.injectWrongCandidate !== 'boolean' ||
        context.used
      )
        return { reply: refuse('INVALID_TEAM_RUN') };
      if (message.type === 'BEGIN_ATTEMPT' && !validTarget(message.target)) {
        return { reply: refuse('INVALID_CHECK_TARGET') };
      }

      if ('scenario' in task) {
        if (message.type !== 'RUN_TEAM' || !storefront)
          return finish(refuse('STOREFRONT_UNAVAILABLE'));
        const result = await runStorefront(
          turn,
          task,
          team.review,
          `${runId}-candidate`,
          message.injectWrongCandidate,
          storefront
        );
        return finish(result.ok ? ok({ ...identity, stages: readRecords() }) : result);
      }
      const plan = await step('plan', () => planLabel(task), ok);
      if (!plan.ok) return finish(plan);
      const build = await step(
        'build',
        () => buildLabel(plan.value, `${runId}-candidate`, message.injectWrongCandidate),
        ok
      );
      if (!build.ok) return finish(build);

      const candidate = build.value;
      if (message.type === 'BEGIN_ATTEMPT') {
        const opened = await openAttempt(
          system,
          turn,
          runId,
          task,
          candidate,
          message.target,
          recovery && ((pending) => recovery.open(assignment, pending, readRecords()))
        );
        if (!opened.ok) return finish(opened);
        const { ownerAddress, execute } = opened.value;
        return {
          context: { used: true, pending: opened.value },
          reply: ok(structuredClone({ ownerAddress, execute, candidate } satisfies OpenAttempt)),
        };
      }
      const check = await step(
        'test',
        () => checkLabel(candidate, task.expectedLabel),
        (fact) => acceptCheck(candidate, fact)
      );
      return finish(check.ok ? await reviewAndDocument(turn, candidate, check.value) : check);
    });
}

export async function startTeams({
  storefront,
  registry = new DefinitionRegistry(),
  review = scriptedReview,
  observeStage,
  paceStage,
  recovery,
}: TeamOptions = {}) {
  const admittedTasks = new Set<string>();
  const readyTeams = new Map<
    ActorAddress,
    { ref: TeamRef; readStages: ReturnType<typeof stageSessions>['snapshot'] }
  >();
  // One-way, detached projection; observer errors and mutations cannot affect stage acceptance.
  const reportStage: StageObserver = (progress) => {
    if (!observeStage) return;
    void Promise.resolve()
      .then(() => observeStage(structuredClone(progress)))
      .catch(() => console.error('SDLC stage observation failed.'));
  };
  const orchestrator = defineBehavior<
    ActorRequest<AllocateTeam, Result<AllocatedTeam>>
  >().onMessage(async ({ message }) => {
    if (message?.type !== 'ALLOCATE_TEAM') return { reply: refuse('UNKNOWN_COMMAND') };
    const assignment = registry.pin(message.task, message.roster);
    if (!assignment.ok) return { reply: assignment };
    const { task } = assignment.value;
    if (admittedTasks.has(task.id)) return { reply: refuse('TASK_ALREADY_ASSIGNED') };
    const runId = crypto.randomUUID();
    const port = recovery?.(task.id);
    const sessions = stageSessions(
      system,
      assignment.value,
      runId,
      reportStage,
      paceStage,
      port && { records: [], reviewSessions: 0, onReviewSpawn: () => port.spawned() }
    );
    const ref = await system.spawn(
      teamBehavior(system, assignment.value, runId, review, sessions, port, undefined, storefront),
      { id: runId, supervision: { strategy: 'stop' } }
    );
    admittedTasks.add(task.id);
    readyTeams.set(ref.address, { ref, readStages: sessions.snapshot });
    const allocated: AllocatedTeam = {
      address: ref.address,
      assignment: structuredClone(assignment.value),
    };
    return { reply: ok(allocated) }; // Allocation creates an idle actor; it never sends Run.
  });

  const topology = defineTopology({
    nodes: { local: node('sdlc') },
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

  function connect(
    ref: TeamRef,
    attempt: OpenAttempt,
    readStages: ReturnType<typeof stageSessions>['snapshot']
  ) {
    async function send(event: ReceiptSignal | ReviewHandoff) {
      return (await ref.isAlive()) ? ref.ask(event, 15_000) : refuse('TEAM_NOT_FOUND');
    }
    return {
      ...attempt,
      readStages,
      deliver: (event: ReceiptSignal) => send(event),
      handoff: (event: ReviewHandoff) => send(event),
    };
  }
  return {
    registry,
    system, // Trusted host access for this local demo and for directory inspection in tests.
    allocateTeam: (task: WorkItem, roster: Roster) =>
      allocator.ask({ type: 'ALLOCATE_TEAM', task, roster }),
    async restoreAttempt(saved: TeamCheckpoint, port: TeamRecovery) {
      const { assignment, pending, records, reviewSessions, decision } = saved;
      const id = pending.execute.trace.teamId;
      const phase = decision === 'awaitingReceipt' ? 'unknown' : decision;
      const owner = await system.spawn(taskCheckBehavior(pending.execute.binding, phase), {
        id: `${id}-task-check`,
      });
      const restored = { ...pending, ownerAddress: owner.address };
      const sessions = stageSessions(system, assignment, id, reportStage, paceStage, {
        records,
        reviewSessions,
        onReviewSpawn: () => port.spawned(),
      });
      const team = await system.spawn(
        teamBehavior(system, assignment, id, review, sessions, port, restored),
        { id, supervision: { strategy: 'stop' } }
      );
      admittedTasks.add(assignment.task.id);
      return connect(team, restored, sessions.snapshot);
    },
    async beginAttempt(address: ActorAddress, target: CheckTarget, injectWrongCandidate = false) {
      if (!validTarget(target)) return refuse('INVALID_CHECK_TARGET');
      const ready = readyTeams.get(address);
      if (!ready) return refuse('NOT_A_READY_TEAM');
      readyTeams.delete(address);
      const { ref, readStages } = ready;
      if (!(await ref.isAlive())) return refuse('TEAM_NOT_FOUND');
      let connected = false;
      try {
        const opened = await ref.ask(
          { type: 'BEGIN_ATTEMPT', target: structuredClone(target), injectWrongCandidate },
          15_000
        );
        if (!opened.ok) return opened;
        // Local host capability, not part of the serializable executor request.
        const attempt = connect(ref, opened.value, readStages);
        connected = true;
        return ok(attempt);
      } finally {
        if (!connected) await ref.stop();
      }
    },
    async runTeam(
      address: ActorAddress,
      injectWrongCandidate = false
    ): Promise<Result<TeamReport>> {
      const ready = readyTeams.get(address);
      if (!ready) return refuse('NOT_A_READY_TEAM');
      readyTeams.delete(address);
      const team = ready.ref;
      if (!(await team.isAlive())) return refuse('TEAM_NOT_FOUND');
      try {
        return await team.ask(
          { type: 'RUN_TEAM', injectWrongCandidate },
          storefront ? 90_000 : 15_000
        );
      } finally {
        await team.stop();
      }
    },
    stop() {
      readyTeams.clear();
      return runtime.stop();
    },
  };
}
