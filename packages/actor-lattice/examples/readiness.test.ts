// #region rules
import { dependsOn, type LatticeEvent, lattice, wireLatticeRuntime } from '@actor-web/lattice';
import { defineBehavior, startRuntime } from '@actor-web/runtime';
import { defineTopology, node } from '@actor-web/runtime/topology';
import { expect, it } from 'vitest';

const key = 'T-42:r7'; // Both the ticket and the revision are part of the identity.
const receipt = { type: 'build.receipt', key };
const proof = { type: 'test.proof', key };

type Notification = Exclude<LatticeEvent, { type: 'ARTIFACT_PUBLISHED' }>;
const observer = defineBehavior<Notification | { type: 'READ' }>()
  .withContext({ inbox: [] as Notification[] })
  .on({
    DEPENDENCY_SATISFIED: ({ context, message }) => ({
      context: { inbox: [...context.inbox, message] },
    }),
    ACTIVATION_TIMED_OUT: ({ context, message }) => ({
      context: { inbox: [...context.inbox, message] },
    }),
    READ: ({ context }) => ({ reply: context.inbox }),
  });

function evidenceTopology(reviewerNode: 'board' | 'worker') {
  return defineTopology({
    nodes: { board: node('board'), worker: node('worker') },
    actors: {
      evidence: lattice({ id: 'evidence', node: 'board', timeoutMs: 10 }),
      builder: dependsOn({
        id: 'build-observer',
        node: 'board',
        behavior: observer,
        dependencies: [{ lattice: 'evidence', requires: [receipt] }],
      }),
      reviewer: dependsOn({
        id: 'review-observer',
        node: reviewerNode,
        behavior: observer,
        dependencies: [{ lattice: 'evidence', requires: [receipt, proof] }],
      }),
    },
  });
}
// #endregion rules

it.each(['board', 'worker'] as const)(
  'routes review readiness to its owner on %s',
  async (node) => {
    const runtime = await startRuntime(evidenceTopology(node));
    try {
      const wiring = await wireLatticeRuntime(runtime, { timeoutCheckIntervalMs: false });
      const { evidence, builder, reviewer } = runtime.actors;
      // #region publish
      const publish = (type: string, producer: string, artifactKey = key) =>
        evidence.send({
          type: 'PUBLISH_ARTIFACT',
          artifact: {
            type,
            key: artifactKey,
            producer,
            publishedAt: 100,
            payload: { ready: true },
          },
        });
      // #endregion publish
      const flush = async () => {
        await runtime.nodes.board?.system.flush();
        await runtime.nodes.worker?.system.flush();
      };
      try {
        // #region delivery
        await publish('test.proof', 'tester', 'T-42:r6');
        await publish('build.receipt', 'builder');
        await flush();
        const buildInbox = await builder.ask({ type: 'READ' });
        expect(buildInbox.map((event) => event.actorKey)).toEqual(['builder']);
        expect(await reviewer.ask({ type: 'READ' })).toEqual([]);

        // Builder accepted this activation. It must not receive Reviewer's retries.
        await evidence.send({ type: 'ACK_ACTIVATION', activationId: buildInbox[0].activationId });
        await publish('test.proof', 'tester'); // Now both facts match T-42:r7.
        await flush();
        const reviewInbox = await reviewer.ask({ type: 'READ' });
        expect(reviewInbox.map((event) => event.actorKey)).toEqual(['reviewer']);
        const { activationId } = reviewInbox[0];

        await evidence.send({ type: 'CHECK_ACTIVATION_TIMEOUTS', now: 110 });
        await flush();
        const retried = await reviewer.ask({ type: 'READ' });
        expect(retried.map((event) => [event.type, event.activationId])).toEqual([
          ['DEPENDENCY_SATISFIED', activationId],
          ['ACTIVATION_TIMED_OUT', activationId],
          ['DEPENDENCY_SATISFIED', activationId],
        ]);
        await evidence.send({ type: 'ACK_ACTIVATION', activationId });
        await evidence.send({ type: 'CHECK_ACTIVATION_TIMEOUTS', now: 120 });
        await flush();
        expect(await reviewer.ask({ type: 'READ' })).toEqual(retried);
        expect(await builder.ask({ type: 'READ' })).toEqual(buildInbox);
        // #endregion delivery
      } finally {
        await wiring.stop();
      }
    } finally {
      await runtime.stop();
    }
  }
);

it('delivers distinct activations when one fact completes two rules, and unwires both', async () => {
  const runtime = await startRuntime(evidenceTopology('board'));
  try {
    const { evidence, builder, reviewer } = runtime.actors;
    const wiring = await wireLatticeRuntime(runtime, { timeoutCheckIntervalMs: false });
    try {
      for (const [type, producer] of [
        ['test.proof', 'tester'],
        ['build.receipt', 'builder'],
      ]) {
        await evidence.send({
          type: 'PUBLISH_ARTIFACT',
          artifact: { type, key, producer, publishedAt: 100, payload: {} },
        });
      }
      await runtime.nodes.board?.system.flush();
      const build = await builder.ask({ type: 'READ' });
      const review = await reviewer.ask({ type: 'READ' });
      expect(build.map((event) => event.actorKey)).toEqual(['builder']);
      expect(review.map((event) => event.actorKey)).toEqual(['reviewer']);
      expect(build[0].activationId).not.toBe(review[0].activationId);
    } finally {
      await wiring.stop();
    }
    await evidence.send({ type: 'CHECK_ACTIVATION_TIMEOUTS', now: 110 });
    await runtime.nodes.board?.system.flush();
    expect(await builder.ask({ type: 'READ' })).toHaveLength(1);
    expect(await reviewer.ask({ type: 'READ' })).toHaveLength(1);
  } finally {
    await runtime.stop();
  }
});
