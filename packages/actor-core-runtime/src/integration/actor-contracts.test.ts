import { expect, it } from 'vitest';
import { assign, setup } from 'xstate';
import { createActorSystem, defineBehavior } from '../browser.js';

it('keeps empty context stateful and resolves explicit replies without unwrapping reply fields', async () => {
  const system = createActorSystem({ nodeAddress: 'actor-contracts' });
  await system.start();
  try {
    const behavior = defineBehavior<{ type: 'READ' } | { type: 'WRITE' } | { type: 'PAYLOAD' }>()
      .withContext<{ written?: boolean }>({})
      .onMessages({
        READ: ({ context }) => ({ reply: { value: context.written ?? false } }),
        WRITE: async () => ({ context: { written: true }, reply: { type: 'WRITTEN' } }),
        PAYLOAD: () => ({ reply: { payload: ['data'] } }),
      });
    const ref = await system.spawn(behavior);
    expect(await ref.ask({ type: 'READ' })).toEqual({ value: false });
    expect(await ref.ask({ type: 'WRITE' })).toEqual({ type: 'WRITTEN' });
    expect(await ref.ask({ type: 'READ' })).toEqual({ value: true });
    expect(await ref.ask({ type: 'PAYLOAD' })).toEqual({ payload: ['data'] });

    const dynamic = await system.lookup(String(ref.address));
    expect(dynamic).toBeDefined();
    await expect(dynamic?.ask({ type: 'constructor' }, 25)).rejects.toThrow(/timeout/i);
    expect(await ref.ask({ type: 'READ' })).toEqual({ value: true });
  } finally {
    await system.stop();
  }
});

it('spawns a machine builder and its built behavior with the same transitions and context', async () => {
  type Command = { type: 'INCREMENT'; amount: number };
  const machine = setup({ types: { events: {} as Command } }).createMachine({
    context: { count: 0 },
    initial: 'idle',
    states: {
      idle: {
        on: {
          INCREMENT: {
            target: 'finished',
            actions: assign({ count: ({ context, event }) => context.count + event.amount }),
          },
        },
      },
      finished: {},
    },
  });
  const behavior = defineBehavior<Command>().withMachine(machine);
  const system = createActorSystem({ nodeAddress: 'machine-contracts' });
  await system.start();
  try {
    const refs = await Promise.all([system.spawn(behavior), system.spawn(behavior.build())]);
    for (const ref of refs) {
      expect(ref.getSnapshot()).toMatchObject({ value: 'idle', context: { count: 0 } });
      expect(await ref.ask({ type: 'INCREMENT', amount: 3 })).toEqual({
        value: 'finished',
        context: { count: 3 },
      });
      expect(await ref.ask({ type: 'INCREMENT', amount: 2 })).toMatchObject({
        ok: false,
        error: { code: 'INVALID_TRANSITION', state: 'finished' },
      });
    }
  } finally {
    await system.stop();
  }
});
