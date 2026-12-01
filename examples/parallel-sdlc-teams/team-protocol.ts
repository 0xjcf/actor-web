import type { ActorRequest } from '@actor-web/runtime';
import { Address, defineBehavior } from '@actor-web/runtime/browser';
import { type ReviewHandoff, reviewHandoff } from './check-protocol.js';
import { type Assignment, ok, type Result, type Role, refuse, roles } from './definitions.js';
import type { StageRecord, StageSession, StageSessions } from './stage-sessions.js';
import {
  acceptCheck,
  acceptReview,
  type ReviewAdvice,
  type StageFact,
  type TaskRevision,
} from './stages.js';
import { acceptStorefrontReview } from './storefront.js';
import { matchesBinding, type TaskCheckReply } from './task-check.js';
import { type CheckTarget, type PendingAttempt, validTarget } from './team-attempt.js';
import type { TeamRecovery } from './team-recovery.js';

export const teamNode = 'sdlc';
export type TeamReport = TaskRevision & { stages: StageRecord[] };
export type Delivery =
  | { phase: 'unknown' }
  | { phase: 'reviewPending'; handoffId: string }
  | { phase: 'documented'; handoffId: string; report: TeamReport };
export type Admission =
  | { type: 'RUN_TEAM'; injectWrongCandidate: boolean }
  | { type: 'BEGIN_ATTEMPT'; injectWrongCandidate: boolean; target: CheckTarget };

// The dispatch ID identifies this order, not the capability that can complete it.
export type StageOrder = {
  role: Role;
  dispatchId: string;
  injectWrongCandidate: boolean;
  target?: CheckTarget;
  handoffId?: string;
};
export type StageCompletion = {
  type: 'STAGE_COMPLETED';
  capability: string;
  dispatchId: string;
  stage: StageSession;
  result: Result<StageFact | ReviewAdvice | PendingAttempt>;
};
type OwnerDecided = {
  type: 'OWNER_DECIDED';
  capability: string;
  decision: TaskCheckReply;
};
type Context =
  | { phase: 'idle' | 'finished' }
  | { phase: 'pending'; order: StageOrder }
  | { phase: 'awaitingReceipt'; attempt: PendingAttempt };
export type Outcome =
  | { phase: 'accepted'; order: StageOrder }
  | { phase: 'opened'; attempt: PendingAttempt }
  | { phase: 'reported'; report: TeamReport }
  | Delivery;
export type TeamCommand = ActorRequest<
  Admission | StageCompletion | OwnerDecided | ReviewHandoff,
  Result<Outcome>
>;
type Transition = { context?: Context; reply: Result<Outcome> };

export function teamBehavior(
  assignment: Assignment,
  runId: string,
  sessions: StageSessions,
  capability: string,
  hasStorefront: boolean,
  recovery?: TeamRecovery,
  restored?: PendingAttempt
) {
  const { task } = assignment;
  const identity = { taskId: task.id, taskRevision: task.revision };
  const reject = (reason: string): Transition => ({ reply: refuse(reason) });
  const finish = (reply: Result<Outcome>): Transition => ({
    context: { phase: 'finished' },
    reply,
  });
  function schedule(
    role: Role,
    run: Pick<StageOrder, 'target' | 'injectWrongCandidate' | 'handoffId'>
  ): Transition {
    const order: StageOrder = { ...run, role, dispatchId: crypto.randomUUID() };
    return {
      context: { phase: 'pending', order },
      reply: ok({ phase: 'accepted', order: structuredClone(order) }),
    };
  }
  function resume(attempt: PendingAttempt, handoff: ReviewHandoff) {
    sessions.settle(
      attempt.test,
      ok({ ...identity, candidateId: attempt.candidate.candidateId, kind: 'test', passed: true })
    );
    return schedule('review', { injectWrongCandidate: false, handoffId: handoff.handoffId });
  }
  function acceptEvidence(offered: StageFact | ReviewAdvice): Result<StageFact> {
    if ('type' in offered) {
      const records = sessions.readRecords();
      if ('scenario' in task)
        return acceptStorefrontReview(
          task,
          `${runId}-candidate`,
          records.at(-1)?.fact,
          offered.receipt
        );
      const candidate = records.find((record) => record.role === 'build')?.fact;
      return candidate?.kind === 'build' && !('scenario' in candidate)
        ? acceptReview(candidate, offered.receipt)
        : refuse('CANDIDATE_REQUIRED');
    }
    if (offered.kind === 'review') return refuse('REVIEW_ADVICE_REQUIRED');
    if (offered.kind !== 'test') return ok(offered);
    if ('scenario' in offered)
      return offered.checks.length && offered.checks.every((check) => check.passed)
        ? ok(offered)
        : refuse(`CHECK_FAILED · ${offered.summary}`);
    const candidate = sessions.readRecords().at(-1)?.fact;
    return candidate?.kind === 'build' && !('scenario' in candidate)
      ? acceptCheck(candidate, offered)
      : refuse('CANDIDATE_REQUIRED');
  }
  return defineBehavior<TeamCommand>()
    .withContext<Context>(
      restored ? { phase: 'awaitingReceipt', attempt: restored } : { phase: 'idle' }
    )
    .onMessage(({ message, context }): Transition => {
      switch (message?.type) {
        case 'RUN_TEAM':
        case 'BEGIN_ATTEMPT': {
          if (context.phase !== 'idle' || typeof message.injectWrongCandidate !== 'boolean')
            return reject('INVALID_TEAM_RUN');
          if (message.type === 'BEGIN_ATTEMPT' && !validTarget(message.target))
            return reject('INVALID_CHECK_TARGET');
          if ('scenario' in task && (!hasStorefront || message.type !== 'RUN_TEAM'))
            return finish(refuse('STOREFRONT_UNAVAILABLE'));
          return schedule('plan', {
            injectWrongCandidate: message.injectWrongCandidate,
            ...(message.type === 'BEGIN_ATTEMPT' && { target: structuredClone(message.target) }),
          });
        }
        case 'STAGE_COMPLETED': {
          if (
            context.phase !== 'pending' ||
            message.capability !== capability ||
            message.dispatchId !== context.order.dispatchId ||
            message.stage?.role !== context.order.role
          )
            return reject('NOT_PENDING_STAGE');
          const { order } = context;
          const { stage, result } = message;
          const definition = assignment.team[order.role];
          if (
            stage.sessionAddress !==
              Address.from({ node: teamNode, id: `${runId}-${order.role}` }) ||
            stage.definition?.id !== definition.id ||
            stage.definition.revision !== definition.revision
          )
            return reject('NOT_PENDING_STAGE');
          function fail(failure: { ok: false; reason: string }) {
            sessions.settle(stage, failure);
            if (order.handoffId) recovery?.finish(sessions.readRecords());
            return finish(failure);
          }
          if (!result.ok) return fail(result);
          const offered = result.value;
          if ('execute' in offered) {
            const binding = offered.execute.binding;
            if (
              order.role !== 'test' ||
              !order.target ||
              offered.execute.trace.teamId !== runId ||
              offered.execute.trace.testSessionId !== `${runId}-test` ||
              offered.test.sessionAddress !== stage.sessionAddress ||
              binding.workspaceId !== order.target.workspaceId ||
              binding.executorId !== order.target.executorId ||
              binding.executorGeneration !== order.target.executorGeneration ||
              binding.taskId !== task.id ||
              binding.taskRevision !== task.revision ||
              offered.candidate.candidateId !== `${runId}-candidate`
            )
              return reject('NOT_PENDING_CHECK');
            recovery?.open(assignment, offered, sessions.readRecords());
            return {
              context: { phase: 'awaitingReceipt', attempt: offered },
              reply: ok({ phase: 'opened', attempt: structuredClone(offered) }),
            };
          }
          if (('type' in offered ? 'review' : offered.kind) !== order.role)
            return reject('STAGE_EVIDENCE_MISMATCH');
          const accepted = acceptEvidence(offered);
          if (!accepted.ok) return fail(accepted);
          const product = accepted.value;
          if (
            (order.role === 'test' && order.target) ||
            product.kind !== order.role ||
            product.taskId !== task.id ||
            product.taskRevision !== task.revision ||
            ('candidateId' in product && product.candidateId !== `${runId}-candidate`)
          )
            return reject('STAGE_EVIDENCE_MISMATCH');
          sessions.settle(stage, ok(product));
          if (
            'scenario' in product &&
            product.kind === 'review' &&
            product.review.decision === 'hold'
          )
            return finish(refuse('REVIEW_HELD'));
          const next = roles[roles.indexOf(order.role) + 1];
          if (next) return schedule(next, order);
          const report = { ...identity, stages: sessions.readRecords() };
          if (!order.handoffId) return finish(ok({ phase: 'reported', report }));
          recovery?.finish(report.stages);
          return finish(ok({ phase: 'documented', handoffId: order.handoffId, report }));
        }
        case 'OWNER_DECIDED': {
          if (context.phase !== 'awaitingReceipt' || message.capability !== capability)
            return reject('NO_PENDING_CHECK');
          const { attempt } = context;
          const { decision } = message;
          if (!('value' in decision)) return reject(decision.error.code);
          if (!matchesBinding(attempt.execute.binding, decision.context))
            return reject('OWNER_BINDING_MISMATCH');
          if (decision.value === 'unknown') {
            recovery?.decide('unknown', null);
            return { reply: ok({ phase: 'unknown' }) };
          }
          if (decision.value === 'checkFailed') {
            const failure = refuse('CHECK_FAILED');
            recovery?.decide('checkFailed', null);
            sessions.settle(attempt.test, failure);
            return finish(failure);
          }
          const handoff = reviewHandoff(decision, attempt.execute.trace);
          if (!handoff.ok) return { reply: handoff };
          if (!recovery) return resume(attempt, handoff.value);
          recovery.decide('reviewReady', handoff.value);
          return { reply: ok({ phase: 'reviewPending', handoffId: handoff.value.handoffId }) };
        }
        case 'START_REVIEW':
          if (context.phase !== 'awaitingReceipt' || !recovery?.claim(message))
            return reject('NO_PENDING_HANDOFF');
          return resume(context.attempt, message);
        default:
          return reject('INVALID_TEAM_RUN');
      }
    });
}
