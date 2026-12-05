// @vitest-environment node

import { defineBehavior, startRuntime } from '@actor-web/runtime';
import { actor, defineTopology, node } from '@actor-web/runtime/topology';
import { igniteCore } from 'ignite-element/actor-web';
import { expect, it, vi } from 'vitest';

type Add = { type: 'ADD'; amount: number };
type Counted = { type: 'COUNTED'; count: number };

const topology = defineTopology({
  contractVersion: '1.0.0',
  nodes: { server: node('ignite-headless-node') },
  actors: {
    counter: actor({
      id: 'counter',
      node: 'server',
      behavior: () =>
        defineBehavior<Add, Counted>()
          .withContext({ count: 0 })
          .onMessage(({ context, message }) => {
            const count = context.count + message.amount;
            return { context: { count }, emit: [{ type: 'COUNTED', count }] };
          })
          .build(),
    }),
  },
});

it('executes and observes a borrowed Actor-Web source without a DOM', async () => {
  expect(typeof document).toBe('undefined');
  const runtime = await startRuntime(topology);
  const source = runtime.actors.counter.source();
  const close = vi.spyOn(source, 'close');
  const counter = igniteCore({
    source,
    states: ({ context }) => ({ count: context.count }),
    commands: ({ source: actor }) => ({
      add: (amount: number) => actor.send({ type: 'ADD', amount }),
    }),
  });

  try {
    const server = runtime.nodes.server;
    if (!server) {
      throw new Error('Expected the counter server node to be running.');
    }
    const counts: number[] = [];
    const events: number[] = [];
    const watch = counter.watch(({ count }) => counts.push(count));
    const emitted = counter.on('COUNTED', ({ count }) => events.push(count));
    try {
      expect(counter.get('states').count).toBe(0);
      expect(await counter.execute({ command: 'add', input: 2 })).toBeUndefined();
      await server.system.flush();
      expect(counts).toEqual([0, 2]);
      expect(events).toEqual([2]);
      expect(counter.get('states').count).toBe(2);
    } finally {
      watch.unsubscribe();
      emitted.unsubscribe();
      counter.dispose();
    }

    expect(close).not.toHaveBeenCalled();
    await source.send({ type: 'ADD', amount: 1 });
    await server.system.flush();
    expect(source.snapshot().context.count).toBe(3);
    expect(counts).toEqual([0, 2]);
    expect(events).toEqual([2]);
  } finally {
    source.close();
    await runtime.stop();
  }
});
