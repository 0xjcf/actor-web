import { defineBehavior, startRuntime } from '@actor-web/runtime';
import { actor, defineTopology, node } from '@actor-web/runtime/topology';
import { expect, it } from 'vitest';
import { collectActorEvents } from './index.js';

type Command = { type: 'ADD'; value: number };
type Output = { type: 'ADDED'; value: number } | { type: 'AUDIT' };

it('captures matching live events in order and unsubscribes without closing the read model', async () => {
  const counterBehavior = defineBehavior<Command, Output>().on({
    ADD: ({ message }) => ({
      emit: [{ type: 'ADDED', value: message.value }, { type: 'AUDIT' }],
      reply: message.value,
    }),
  });
  const runtime = await startRuntime(
    defineTopology({
      nodes: { local: node('local') },
      actors: { counter: actor({ id: 'counter', node: 'local', behavior: counterBehavior }) },
    })
  );
  const { counter } = runtime.actors;
  const readModel = counter.readModel();

  try {
    expect(await counter.ask({ type: 'ADD', value: 0 })).toBe(0);
    const recording = collectActorEvents(readModel, { types: ['ADDED'] });
    const initial = recording.events();
    try {
      expect(await counter.ask({ type: 'ADD', value: 1 })).toBe(1);
      expect(await counter.ask({ type: 'ADD', value: 2 })).toBe(2);
    } finally {
      recording.close();
      recording.close();
    }

    const remaining = collectActorEvents(readModel);
    try {
      expect(await counter.ask({ type: 'ADD', value: 3 })).toBe(3);
      expect(initial).toEqual([]);
      expect(
        recording.events().map((event) => ({
          type: event.type,
          value: event.type === 'ADDED' ? event.value : undefined,
          address: event.address,
        }))
      ).toEqual([
        { type: 'ADDED', value: 1, address: readModel.address },
        { type: 'ADDED', value: 2, address: readModel.address },
      ]);
      expect(remaining.events().map((event) => event.type)).toEqual(['ADDED', 'AUDIT']);
    } finally {
      remaining.close();
    }
  } finally {
    readModel.close();
    await runtime.stop();
  }
});
