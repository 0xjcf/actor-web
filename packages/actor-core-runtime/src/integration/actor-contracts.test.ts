import { createRequire } from 'node:module';
import { expect, expectTypeOf, it, vi } from 'vitest';
import { assign, setup } from 'xstate';
import type { ActorBehavior } from '../actor-system.js';
import { createActorSystem, defineBehavior } from '../browser.js';
import { actor } from '../topology.js';

it('keeps empty context stateful and resolves explicit replies without unwrapping reply fields', async () => {
  const system = createActorSystem({ nodeAddress: 'actor-contracts' });
  await system.start();
  try {
    const behavior = defineBehavior<{ type: 'READ' } | { type: 'WRITE' } | { type: 'PAYLOAD' }>()
      .withContext<{ written?: boolean }>({})
      .on({
        READ: (params) => {
          expectTypeOf(params.message.type).toEqualTypeOf<'READ'>();
          expectTypeOf<keyof typeof params>().toEqualTypeOf<'message' | 'context'>();
          expect(Object.keys(params).sort()).toEqual(['context', 'message']);
          return { reply: { value: params.context.written ?? false } };
        },
        WRITE: async () => ({ context: { written: true }, reply: { type: 'WRITTEN' } }),
        PAYLOAD: () => ({ reply: { payload: ['data'] } }),
      });
    const ref = await system.spawn(behavior);
    expect(await ref.ask({ type: 'READ' })).toEqual({ value: false });
    expect(await ref.ask({ type: 'WRITE' })).toEqual({ type: 'WRITTEN' });
    expect(await ref.ask({ type: 'READ' })).toEqual({ value: true });
    const payload = await ref.ask({ type: 'PAYLOAD' });
    expectTypeOf(payload).toEqualTypeOf<{ payload: string[] }>();
    expect(payload).toEqual({ payload: ['data'] });

    const dynamic = await system.lookup(String(ref.address));
    expect(dynamic).toBeDefined();
    await expect(dynamic?.ask({ type: 'constructor' }, 25)).rejects.toThrow(/timeout/i);
    expect(await ref.ask({ type: 'READ' })).toEqual({ value: true });
  } finally {
    await system.stop();
  }
});

it('does not disclose the runtime turn on single or plain handlers, even with a host grant', async () => {
  const system = createActorSystem({ nodeAddress: 'shape', tools: { secret: () => 42 } });
  const started = vi.fn();
  const stopped = vi.fn();
  const handler: ActorBehavior<{ type: 'KEYS' }>['onMessage'] = (params) => {
    expectTypeOf<keyof typeof params>().toEqualTypeOf<'message' | 'context'>();
    return { reply: Object.keys(params).sort() };
  };
  await system.start();
  try {
    const bare = await system.spawn({ onMessage: handler });
    const built = await system.spawn(
      defineBehavior<{ type: 'KEYS' }>()
        .onMessage((params) => ({
          reply: Object.keys(params).sort(),
        }))
        .onStart(started)
        .onStop(stopped)
    );
    for (const target of [bare, built]) {
      await expect(target.ask({ type: 'KEYS' })).resolves.toEqual(['context', 'message']);
      await target.stop();
    }
    expect(started.mock.calls).toEqual([[]]);
    expect(stopped.mock.calls).toEqual([[]]);
  } finally {
    await system.stop();
  }
});

it('intersects topology declarations with host grants for a tool-enabled callback', async () => {
  const registry = {
    allowed: (input: { n: number }) => input.n + 1,
    hostOnly: vi.fn(() => 0),
    declaredOnly: vi.fn(() => 0),
  };
  const descriptor = actor.withTools<typeof registry>()({
    id: 'worker',
    node: 'grants',
    tools: ['allowed', 'declaredOnly'],
    behavior: (define) =>
      define<{ type: 'RUN'; n: number }>()
        .withContext({})
        .on({
          RUN: async (params) => {
            expectTypeOf<keyof typeof params>().toEqualTypeOf<'message' | 'context' | 'tools'>();
            const { message, tools } = params;
            expect(Object.keys(params).sort()).toEqual(['context', 'message', 'tools']);
            expect(tools.list()).toEqual(['allowed']);
            expect(tools.has('hostOnly')).toBe(false);
            // @ts-expect-error A registered but undeclared tool is not in the typed toolbox.
            expect(tools.get('hostOnly')).toBeUndefined();
            // @ts-expect-error A dynamic caller cannot bypass the topology declaration either.
            await expect(tools.execute('hostOnly', {})).rejects.toThrow('not registered');
            await expect(tools.execute('declaredOnly', {})).rejects.toThrow('not registered');
            const invalidInput = () => {
              // @ts-expect-error The typed execute overload must reject a wrong payload.
              void tools.execute('allowed', { n: 'bad' });
              // @ts-expect-error Explicit return/input generics cannot override a typed registry.
              void tools.execute<string, string>('allowed', 'bad');
            };
            expectTypeOf(invalidInput).toBeFunction();
            const value = await tools.execute('allowed', { n: message.n });
            expectTypeOf(value).toEqualTypeOf<number>();
            return { reply: value };
          },
        }),
  });
  const system = createActorSystem({
    nodeAddress: 'grants',
    tools: registry,
    toolAccess: { 'actor://grants/worker': ['allowed', 'hostOnly'] },
  });
  await system.start();
  try {
    const ref = await system.spawn(descriptor.behavior, { id: 'worker' });
    await expect(ref.ask({ type: 'RUN', n: 3 })).resolves.toBe(4);
    expect(registry.hostOnly).not.toHaveBeenCalled();
    expect(registry.declaredOnly).not.toHaveBeenCalled();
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

// CJS entry points are independently bundled; a node must honor the registration
// made by the builder's entry point instead of looking only in its local registry.
it('runs a browser-authored machine in the built CommonJS runtime', async () => {
  const require = createRequire(import.meta.url);
  const browser: typeof import('../browser.js') = require('@actor-web/runtime/browser');
  const runtime: typeof import('../index.js') = require('@actor-web/runtime');
  const system = runtime.createActorSystem({ nodeAddress: 'entries' });
  const machine = setup({ types: { events: {} as { type: 'FINISH' } } }).createMachine({
    initial: 'idle',
    states: { idle: { on: { FINISH: 'done' } }, done: {} },
  });
  await system.start();
  try {
    const ref = await system.spawn(browser.defineBehavior().withMachine(machine));
    await expect(ref.ask({ type: 'FINISH' })).resolves.toMatchObject({ value: 'done' });
  } finally {
    await system.stop();
  }
});
