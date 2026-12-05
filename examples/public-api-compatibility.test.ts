import * as runtime from '@actor-web/runtime';
import * as browser from '@actor-web/runtime/browser';
import * as server from '@actor-web/runtime/node';
import * as topology from '@actor-web/runtime/topology';
import { expect, expectTypeOf, it } from 'vitest';

it('reserves primary operations for their canonical entry points', () => {
  expect(topology.defineTopology).toBeTypeOf('function');
  expect(topology).not.toHaveProperty('defineActorWebTopology');
  for (const key of ['actor', 'node', 'supervisor', 'defineTopology', 'defineActorWebTopology']) {
    expect(runtime).not.toHaveProperty(key);
  }
  expect(browser).not.toHaveProperty('defineBehavior');
  expect(server.serveHttp).toBeTypeOf('function');
});

it('preserves actor descriptor inference', () => {
  type Command = { type: 'READ' };
  const app = topology.defineTopology({
    nodes: { local: topology.node('local') },
    actors: {
      reader: topology.actor({
        id: 'reader',
        node: 'local',
        behavior: runtime
          .defineBehavior<Command>()
          .withContext({ count: 0 })
          .onMessage(() => {}),
      }),
    },
  });
  type Reader = typeof app.actors.reader;
  expectTypeOf<topology.ActorMessageOf<Reader>>().toEqualTypeOf<Command>();
  expectTypeOf<topology.ActorContextOf<Reader>>().toEqualTypeOf<{ count: number }>();
});

it('carries distinct replies from behavior to spawn, lookup, and command sources', async () => {
  type Command =
    | { type: 'ADD'; amount: number }
    | { type: 'READ' }
    | { type: 'RESET_OR_READ'; reset: boolean };
  const behavior = runtime
    .defineBehavior<Command>()
    .withContext({ count: 0 })
    .on({
      async ADD({ context, message }) {
        expectTypeOf(message.amount).toEqualTypeOf<number>();
        const count = context.count + message.amount;
        return { context: { count }, reply: { value: count } };
      },
      READ: ({ context }) => ({ reply: { type: 'COUNT', payload: context.count } as const }),
      RESET_OR_READ: ({ context, message }) =>
        message.reset ? { context: { count: 0 } } : { reply: context.count },
    })
    .onStop(() => {});
  const app = topology.defineTopology({
    nodes: { local: topology.node('local') },
    actors: {
      counter: topology.actor({ id: 'counter', node: 'local', behavior }),
      label: topology.actor({
        id: 'label',
        node: 'local',
        behavior: runtime
          .defineBehavior<{ type: 'GET_LABEL' }>()
          .on({ GET_LABEL: () => ({ reply: 'counter' }) }),
      }),
      instance: topology.actor({
        id: (params: { id: string }) => params.id,
        node: 'local',
        behavior: () => behavior.build(),
      }),
    },
  });
  const host = await runtime.startRuntime(app);
  try {
    const local = host.nodes.local;
    if (!local) throw new Error('Missing local node');
    const builder = await local.system.spawn(behavior);
    const built = await local.system.spawn(behavior.build());
    const fromSpawnAddress = await local.system.lookup(built.address);
    const fromTopologyAddress = await local.system.lookup(app.actors.counter.address);
    const dynamic = await local.system.lookup(String(built.address));
    const { counter, instance: family } = host.actors;
    const selected = await family.instance({ id: 'other-counter' });
    const parameterized = await local.system.lookup(
      app.actors.instance.resolveAddress({ id: 'other-counter' })
    );
    if (!fromSpawnAddress || !fromTopologyAddress || !dynamic || !parameterized) {
      throw new Error('Missing registered actor');
    }
    expectTypeOf(counter.send).toEqualTypeOf(built.send);
    expectTypeOf(counter.ask).toEqualTypeOf(built.ask);
    expectTypeOf(() => counter.ask({ type: 'READ' }, 1000)).returns.toEqualTypeOf<
      Promise<{ readonly type: 'COUNT'; readonly payload: number }>
    >();

    for (const ref of [
      builder,
      built,
      fromSpawnAddress,
      fromTopologyAddress,
      parameterized,
      selected,
    ]) {
      expectTypeOf(ref.getSnapshot().context).toEqualTypeOf<{ count: number }>();
      expectTypeOf(() => ref.ask({ type: 'ADD', amount: 1 })).returns.toEqualTypeOf<
        Promise<{ value: number }>
      >();
      expectTypeOf(() => runtime.ask(ref, { type: 'READ' })).returns.toEqualTypeOf<
        Promise<{ readonly type: 'COUNT'; readonly payload: number }>
      >();
      expectTypeOf(() => ref.ask({ type: 'RESET_OR_READ', reset: true })).returns.toEqualTypeOf<
        Promise<unknown>
      >();
    }
    const commands = host.actors.counter.commands();
    const added = await commands.ask({ type: 'ADD', amount: 2 });
    expectTypeOf(added).toEqualTypeOf<{ value: number }>();
    expect(added).toEqual({ value: 2 });
    expect(await fromTopologyAddress.ask({ type: 'READ' })).toEqual({ type: 'COUNT', payload: 2 });
    expectTypeOf(dynamic.getSnapshot().context).toBeUnknown();
    expectTypeOf(() => dynamic.ask({ type: 'READ' })).returns.toEqualTypeOf<Promise<unknown>>();

    // These closures are compiled but never called.
    // @ts-expect-error A fixed actor has no instance selector.
    expectTypeOf(() => counter.instance({ id: 'counter' }));
    // @ts-expect-error A direct messaging handle does not own actor shutdown.
    expectTypeOf(() => counter.stop());
    // @ts-expect-error Direct send checks the command payload.
    expectTypeOf(() => counter.send({ type: 'ADD', amount: '1' }));
    // @ts-expect-error The caller cannot choose the reply type on a direct ask.
    expectTypeOf(() => counter.ask<number>({ type: 'READ' }));
    // @ts-expect-error A family has no concrete recipient until an instance is selected.
    expectTypeOf(() => family.ask({ type: 'READ' }));
    // @ts-expect-error A family cannot receive fire-and-forget messages either.
    expectTypeOf(() => family.send({ type: 'READ' }));
    // @ts-expect-error Instance parameters come from the descriptor's ID function.
    expectTypeOf(() => family.instance({ id: 123 }));
    // @ts-expect-error The selected instance retains its behavior's commands.
    expectTypeOf(() => selected.ask({ type: 'GET_LABEL' }));
    expectTypeOf(() => {
      // @ts-expect-error A typed ref must not become a dynamic sender by assignment.
      const widened: runtime.ActorRef = builder;
      return widened;
    });
    // @ts-expect-error ADD requires a numeric amount.
    expectTypeOf(() => built.send({ type: 'ADD', amount: '1' }));
    // @ts-expect-error The caller cannot choose the response type.
    expectTypeOf(() => built.ask<string>({ type: 'READ' }));
    // @ts-expect-error Keys are taken from the topology.
    expectTypeOf(() => host.requireActor('missing'));
    // @ts-expect-error Command sources also reject unknown commands.
    expectTypeOf(() => commands.send({ type: 'MISSING' }));

    const gateway = { url: 'ws://unused' };
    const gatewayReply = () =>
      browser.createGatewayCommandSource(app.actors.counter, { gateway }).ask({ type: 'READ' });
    expectTypeOf(gatewayReply).returns.toEqualTypeOf<
      Promise<{ readonly type: 'COUNT'; readonly payload: number }>
    >();
    expectTypeOf(() =>
      app.commands('counter', { gateway }).ask({ type: 'ADD', amount: 1 })
    ).returns.toEqualTypeOf<Promise<{ value: number }>>();
    expectTypeOf(() =>
      browser
        .createClient(app, { gateway })
        .actors.counter.commands()
        .ask({ type: 'ADD', amount: 1 })
    ).returns.toEqualTypeOf<Promise<{ value: number }>>();
    expectTypeOf(() =>
      browser.createGatewayCommandSource({ address: built.address, gateway }).ask({ type: 'READ' })
    ).returns.toEqualTypeOf<Promise<unknown>>();

    expectTypeOf((node: server.ServedNode<typeof app>) =>
      server
        .serveHttp(node)
        .for(app.actors.counter)
        .post('/counter', async (_request, response, { actor }) => {
          const result = await actor.ask({ type: 'ADD', amount: 1 });
          expectTypeOf(result).toEqualTypeOf<{ value: number }>();
          // @ts-expect-error The counter cannot handle commands for the label actor.
          expectTypeOf(() => actor.ask({ type: 'GET_LABEL' }));
          return response.ok(result);
        })
        .for(app.actors.label)
        .get('/label', async (_request, response, { actor }) => {
          const result = await actor.ask({ type: 'GET_LABEL' });
          expectTypeOf(result).toEqualTypeOf<string>();
          return response.ok(result);
        })
    );
  } finally {
    await host.stop();
  }
});

it('checks keyed handler coverage and declared reply types', () => {
  type Command = runtime.ActorRequest<{ type: 'READ' }, number> | { type: 'CLEAR' };
  const builder = runtime.defineBehavior<Command>();
  expectTypeOf(() => builder.on({ READ: () => ({ reply: 1 }), CLEAR: () => {} }));
  // @ts-expect-error Each declared command must have a handler.
  expectTypeOf(() => builder.on({ READ: () => ({ reply: 1 }) }));
  expectTypeOf(() =>
    builder.on({
      // @ts-expect-error The reply declared by the producer is numeric.
      READ: () => ({ type: 'COUNT', reply: 'incorrect' }),
      CLEAR: () => {},
    })
  );
  expectTypeOf(() =>
    builder.on({
      READ: () => ({ reply: 1 }),
      CLEAR: () => {},
      // @ts-expect-error Unknown command keys are not accepted.
      UNKNOWN: () => {},
    })
  );
});
