import type { ActorRef, ActorSystem } from '@actor-web/runtime';
import type { ExecuteCheck, ReviewHandoff } from './check-protocol.js';
import { type Assignment, ok, type Result, refuse } from './definitions.js';
import type { StageSessions } from './stage-sessions.js';
import {
  buildLabel,
  checkLabel,
  documentLabel,
  planLabel,
  type ReviewAdvice,
  type ReviewAdvisor,
  type StageFact,
} from './stages.js';
import { type ReleaseFact, type StorefrontOptions, storefrontStage } from './storefront.js';
import type { ReceiptSignal } from './task-check.js';
import { type OpenAttempt, openAttempt, prepareAttempt } from './team-attempt.js';
import type {
  Delivery,
  Outcome,
  StageCompletion,
  StageOrder,
  TeamCommand,
} from './team-protocol.js';

export function teamDriver(
  system: ActorSystem,
  ref: ActorRef<unknown, TeamCommand>,
  { task, team }: Assignment,
  runId: string,
  capability: string,
  stopped: AbortSignal,
  sessions: StageSessions,
  review: ReviewAdvisor,
  storefront?: StorefrontOptions
) {
  const candidateId = `${runId}-candidate`;
  async function runStage(
    order: StageOrder,
    sessionId: string
  ): Promise<Result<StageFact | ReviewAdvice | ExecuteCheck>> {
    const { role, target, injectWrongCandidate } = order;
    const facts = sessions.readRecords().map((r) => r.fact);
    if ('scenario' in task)
      return storefront
        ? storefrontStage(
            role,
            facts,
            task,
            team.review,
            candidateId,
            injectWrongCandidate,
            storefront
          )
        : refuse('STOREFRONT_UNAVAILABLE');

    const [plan, candidate, check, approved] = facts.filter(
      (fact): fact is Exclude<StageFact, ReleaseFact> => !('scenario' in fact)
    );
    if (role === 'plan') return ok(planLabel(task));
    if (plan?.kind !== 'plan') return refuse('PLAN_REQUIRED');
    if (role === 'build') return ok(buildLabel(plan, candidateId, injectWrongCandidate));
    if (candidate?.kind !== 'build') return refuse('CANDIDATE_REQUIRED');
    if (role === 'test')
      return target
        ? prepareAttempt(runId, sessionId, task, candidate, target)
        : ok(checkLabel(candidate, task.expectedLabel));
    if (check?.kind !== 'test' || !check.passed) return refuse('CHECK_REQUIRED');
    if (role === 'review') {
      const definition = team.review;
      const evidence = {
        check,
        ...(definition.evidenceGrants.includes('read_candidate') && { candidate }),
      };
      return ok({
        type: 'REVIEW_ADVICE',
        receipt: await review(structuredClone({ definition, taskRequest: task.request, evidence })),
      });
    }
    return approved?.kind === 'review'
      ? ok(documentLabel(candidate, approved))
      : refuse('REVIEW_REQUIRED');
  }
  const stop = () => (stopped.aborted ? Promise.resolve() : ref.stop());

  async function exchange(message: TeamCommand, timeout: number): Promise<Result<Outcome>> {
    return (await ref.isAlive()) && !stopped.aborted
      ? ref.ask(message, timeout)
      : refuse('TEAM_NOT_FOUND');
  }

  // This loop is a host adapter, never a Team handler. Only Team can issue the next order.
  async function drive(message: TeamCommand, budget = 15_000) {
    const deadline = Date.now() + budget;
    const remaining = () => Math.max(1, deadline - Date.now());
    let response = await exchange(message, remaining());
    while (response.ok && response.value.phase === 'accepted') {
      if (stopped.aborted) return refuse('TEAM_NOT_FOUND');
      if (Date.now() >= deadline) {
        await stop();
        return refuse('TEAM_TIMEOUT');
      }
      const { order } = response.value;
      const timeout = Math.min(
        remaining(),
        'scenario' in task && order.role === 'review' ? 35_000 : 2_000
      );
      const { stage, result } = await sessions.run(
        order,
        (sessionId) => runStage(order, sessionId),
        timeout,
        stopped
      );
      const complete = (result: StageCompletion['result']) =>
        exchange(
          { type: 'STAGE_COMPLETED', capability, dispatchId: order.dispatchId, stage, result },
          remaining()
        );
      if (!result.ok) return complete(result);
      const product = result.value;
      if ('type' in product && product.type === 'EXECUTE_CHECK') {
        const execute = product;
        const candidate = sessions.readRecords().find((r) => r.role === 'build')?.fact;
        if (!candidate || candidate.kind !== 'build' || 'scenario' in candidate)
          return refuse('CANDIDATE_REQUIRED');
        if (stopped.aborted) return refuse('TEAM_NOT_FOUND');
        return openAttempt(system, execute, (ownerAddress) =>
          complete(ok({ ownerAddress, candidate, execute, test: stage }))
        );
      }
      response = await complete(ok(product));
    }
    return response;
  }
  function connect(attempt: OpenAttempt) {
    async function deliver(message: ReceiptSignal | ReviewHandoff): Promise<Result<Delivery>> {
      if (!(await ref.isAlive())) return refuse('TEAM_NOT_FOUND');
      let command: TeamCommand;
      if (message.type === 'START_REVIEW') command = message;
      else {
        const owner = await system.lookup(attempt.ownerAddress);
        if (stopped.aborted) return refuse('TEAM_NOT_FOUND');
        if (!owner) return refuse('OWNER_UNAVAILABLE');
        const decision = await owner.ask(message);
        command = { type: 'OWNER_DECIDED', capability, decision };
      }
      const reply = await drive(command).catch(async (error: unknown) => {
        // A claimed but interrupted Review is not retryable. Keep its owner for inspection.
        await stop();
        throw error;
      });
      if (!reply.ok) return reply;
      switch (reply.value.phase) {
        case 'unknown':
        case 'reviewPending':
        case 'documented':
          return ok(reply.value);
        default:
          return refuse('UNEXPECTED_TEAM_OUTCOME');
      }
    }
    return {
      ...structuredClone({
        ownerAddress: attempt.ownerAddress,
        candidate: attempt.candidate,
        execute: attempt.execute,
      }),
      readStages: sessions.snapshot,
      deliver: (event: ReceiptSignal) => deliver(event),
      handoff: (event: ReviewHandoff) => deliver(event),
    };
  }
  return {
    address: ref.address,
    drive,
    connect,
    stop,
  };
}
