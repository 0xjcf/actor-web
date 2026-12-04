import { describe, expect, it, vi } from 'vitest';
import { emit, setup } from 'xstate';
import { startRuntime } from '../actor-web-client.js';
import { actor, defineTopology, node } from '../topology.js';
import { defineBehavior } from '../unified-actor-builder.js';

type PingEvent = { type: 'PING' };
type PongEmitted = { type: 'PONG'; seq: number };

// A machine whose only behavior is to emit a domain event via XState v5 emit(...).
const emitterMachine = setup({
  types: {
    context: {} as { seq: number },
    events: {} as PingEvent,
    emitted: {} as PongEmitted,
  },
}).createMachine({
  id: 'emitter',
  initial: 'idle',
  context: { seq: 1 },
  states: {
    idle: {
      on: { PING: { actions: emit(({ context }) => ({ type: 'PONG', seq: context.seq })) } },
    },
  },
});

function createEmitter() {
  return defineBehavior<PingEvent, PongEmitted>().withMachine(emitterMachine).build();
}

function createCollector() {
  return defineBehavior<PongEmitted>()
    .withContext({ pongs: [] as number[] })
    .onMessage(({ message, context }) =>
      message.type === 'PONG' ? { context: { pongs: [...context.pongs, message.seq] } } : {}
    )
    .build();
}

function crossNodeTopology() {
  return defineTopology({
    nodes: { publisher: node('publisher-node'), subscriber: node('subscriber-node') },
    actors: {
      emitter: actor({ id: 'emitter', node: 'publisher', behavior: createEmitter }),
      collector: actor({ id: 'collector', node: 'subscriber', behavior: createCollector }),
    },
    subscriptions: [{ from: 'emitter', to: 'collector', events: ['PONG'] }],
  });
}

describe('topology declarative subscriptions', () => {
  it('wires a declared subscription on start so a publisher emit reaches the subscriber', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const topology = defineTopology({
      nodes: { local: node('local') },
      actors: {
        emitter: actor({ id: 'emitter', node: 'local', behavior: createEmitter }),
        collector: actor({ id: 'collector', node: 'local', behavior: createCollector }),
      },
      subscriptions: [{ from: 'emitter', to: 'collector', events: ['PONG'] }],
    });

    const runtime = await startRuntime(topology);
    try {
      await runtime.requireActor('emitter').send({ type: 'PING' });
      await runtime.nodes.local?.system.flush();

      expect(runtime.requireActor('collector').getSnapshot().context).toEqual({ pongs: [1] });
      const deadLetters = (
        runtime.nodes.local?.system as unknown as {
          deadLetterQueue: { getAll(): ReadonlyArray<{ messageType: string; reason: string }> };
        }
      ).deadLetterQueue.getAll();
      expect(deadLetters).toEqual([]);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
      await runtime.stop();
    }
  });

  it('fans out to multiple subscribers via to: [...]', async () => {
    const topology = defineTopology({
      nodes: { local: node('local') },
      actors: {
        emitter: actor({ id: 'emitter', node: 'local', behavior: createEmitter }),
        collectorA: actor({ id: 'collectorA', node: 'local', behavior: createCollector }),
        collectorB: actor({ id: 'collectorB', node: 'local', behavior: createCollector }),
      },
      subscriptions: [{ from: 'emitter', to: ['collectorA', 'collectorB'], events: ['PONG'] }],
    });

    const runtime = await startRuntime(topology);
    try {
      await runtime.requireActor('emitter').send({ type: 'PING' });
      await runtime.nodes.local?.system.flush();

      expect(runtime.requireActor('collectorA').getSnapshot().context).toEqual({ pongs: [1] });
      expect(runtime.requireActor('collectorB').getSnapshot().context).toEqual({ pongs: [1] });
    } finally {
      await runtime.stop();
    }
  });

  it.each(['publisher', 'subscriber'] as const)(
    'merges repeated declarative filters with collectors on the %s node',
    async (collectorNode) => {
      type Fact = { type: 'FIRST' } | { type: 'SECOND' } | { type: 'OTHER' };
      const publish = defineBehavior<{ type: 'GO' }, Fact>()
        .withContext({})
        .onMessage(() => ({ emit: [{ type: 'FIRST' }, { type: 'SECOND' }, { type: 'OTHER' }] }))
        .build();
      const collect = defineBehavior<Fact>()
        .withContext({ received: [] as Fact['type'][] })
        .onMessage(({ message, context }) => ({
          context: { received: [...context.received, message.type] },
        }))
        .build();
      const topology = defineTopology({
        nodes: { publisher: node('publisher-node'), subscriber: node('subscriber-node') },
        actors: {
          emitter: actor({ id: 'emitter', node: 'publisher', behavior: publish }),
          filtered: actor({ id: 'filtered', node: collectorNode, behavior: collect }),
          omitted: actor({ id: 'omitted', node: collectorNode, behavior: collect }),
          empty: actor({ id: 'empty', node: collectorNode, behavior: collect }),
        },
        subscriptions: [
          { from: 'emitter', to: 'omitted' },
          { from: 'emitter', to: ['filtered', 'omitted', 'empty'], events: ['FIRST'] },
          { from: 'emitter', to: 'empty', events: [] },
          { from: 'emitter', to: ['filtered', 'omitted', 'empty'], events: ['SECOND'] },
          { from: 'emitter', to: 'filtered', events: ['SECOND'] },
        ],
      });

      const runtime = await startRuntime(topology);
      try {
        const publisher = runtime.nodes.publisher;
        const collectors = runtime.nodes[collectorNode];
        if (!publisher || !collectors) throw new Error('Expected the topology nodes to start');
        const { filtered, omitted, empty } = collectors.actors;
        const assertDelivery = (rounds: number) => {
          const expected = (facts: string[]) => Array.from({ length: rounds }, () => facts).flat();
          expect(filtered.require().getSnapshot().context.received).toEqual(
            expected(['FIRST', 'SECOND'])
          );
          expect(omitted.require().getSnapshot().context.received).toEqual(
            expected(['FIRST', 'SECOND', 'OTHER'])
          );
          expect(empty.require().getSnapshot().context.received).toEqual(
            expected(['FIRST', 'SECOND', 'OTHER'])
          );
        };

        await publisher.system.flush();
        await collectors.system.flush();
        await runtime.actors.emitter.send({ type: 'GO' });
        await publisher.system.flush();
        await collectors.system.flush();
        assertDelivery(1);

        if (collectorNode === 'subscriber') {
          await collectors.transport.disconnect('publisher-node');
          await collectors.system.flush();
          await publisher.system.flush();
          await runtime.actors.emitter.send({ type: 'GO' });
          await publisher.system.flush();
          await collectors.system.join(['publisher-node']);
          await collectors.system.flush();
          await publisher.system.flush();
          await runtime.actors.emitter.send({ type: 'GO' });
          await publisher.system.flush();
          await collectors.system.flush();
          assertDelivery(2);
        }
      } finally {
        await runtime.stop();
      }
    }
  );

  it('delivers each emitted event once when startRuntime starts both endpoint nodes', async () => {
    const runtime = await startRuntime(crossNodeTopology());
    try {
      const collector = runtime.nodes.subscriber?.actors.collector.get();
      if (!collector) throw new Error('Expected the collector on the subscriber node');

      await runtime.actors.emitter.send({ type: 'PING' });
      await runtime.nodes.publisher?.system.flush();
      await runtime.nodes.subscriber?.system.flush();
      await vi.waitFor(() =>
        expect(collector.getSnapshot().context.pongs.length).toBeGreaterThan(0)
      );

      expect(collector.getSnapshot().context.pongs).toEqual([1]);
    } finally {
      await runtime.stop();
    }
  });

  it.each(['publisher', 'subscriber'] as const)(
    'starts just the %s node without requiring the other endpoint',
    async (selected) => {
      const runtime = await startRuntime(crossNodeTopology(), { nodes: [selected] });
      try {
        expect(Object.keys(runtime.nodes)).toEqual([selected]);
      } finally {
        await runtime.stop();
      }
    }
  );

  it('constrains subscription from/to/events at compile time', () => {
    const actors = {
      emitter: actor({ id: 'emitter', node: 'local', behavior: createEmitter }),
      collector: actor({ id: 'collector', node: 'local', behavior: createCollector }),
    };

    // Valid: PONG is in the emitter's emitted-event union.
    defineTopology({
      nodes: { local: node('local') },
      actors,
      subscriptions: [{ from: 'emitter', to: 'collector', events: ['PONG'] }],
    });

    defineTopology({
      nodes: { local: node('local') },
      actors,
      // @ts-expect-error - 'NOPE' is not an event the emitter emits
      subscriptions: [{ from: 'emitter', to: 'collector', events: ['NOPE'] }],
    });

    defineTopology({
      nodes: { local: node('local') },
      actors,
      // @ts-expect-error - 'ghost' is not an actor key
      subscriptions: [{ from: 'ghost', to: 'collector', events: ['PONG'] }],
    });

    expect(true).toBe(true);
  });
});
