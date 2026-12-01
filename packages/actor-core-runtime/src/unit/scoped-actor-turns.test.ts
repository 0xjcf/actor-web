import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { createMachine, emit } from 'xstate';
import type { ActorAddress, ActorBehavior } from '../actor-system.js';
import type { ActorSystemImpl as RuntimeSystem } from '../actor-system-impl.js';
import type { AutoPublishingRegistry } from '../auto-publishing.js';
import type { DeadLetterQueue } from '../messaging/dead-letter-queue.js';
import type { ActorRequest, ask as runtimeAsk } from '../request-reply.js';
import type { ActorSnapshot } from '../types.js';

function gate() {
  let open = () => {};
  const pending = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, pending };
}

async function fallbackRuntime() {
  if (typeof process.getBuiltinModule === 'function') {
    vi.spyOn(process, 'getBuiltinModule').mockReturnValue(undefined);
  }
  vi.resetModules();
  const [{ ActorSystemImpl }, { defineBehavior }, contexts] = await Promise.all([
    import('../actor-system-impl.js'),
    import('../unified-actor-builder.js'),
    import('../actor-context-manager.js'),
  ]);
  expect(contexts.supportsOverlappingTopLevelAsyncRuns()).toBe(false);
  return { ActorSystemImpl, defineBehavior, contexts };
}

function deadLettersFor(system: RuntimeSystem, address: ActorAddress) {
  return (system as unknown as { deadLetterQueue: DeadLetterQueue }).deadLetterQueue
    .getByActor(address)
    .map((letter) => ({
      type: letter.message.type,
      reason: letter.reason,
      attempts: letter.attempts,
    }));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('actor incarnation and scoped turns', () => {
  it('rejects same-address spawn until the old stop finishes asynchronous cleanup', async () => {
    const { ActorSystemImpl, defineBehavior } = await fallbackRuntime();
    const system = new ActorSystemImpl({ nodeAddress: 'test-node' });
    await system.start();
    const stopProjectionEntered = gate();
    const releaseProjection = gate();
    let stopping: Promise<void> | undefined;
    try {
      const makeBehavior = () => defineBehavior().onMessage(() => ({ reply: 'fresh' }));
      const original = await system.spawn(makeBehavior(), { id: 'target' });
      const { totalActors } = await system.getSystemStats();
      const projectionRuntime = system as unknown as {
        publishRemoteSnapshotProjection(
          address: ActorAddress,
          snapshot: ActorSnapshot,
          previousSnapshot?: ActorSnapshot
        ): Promise<void>;
      };
      const publish = projectionRuntime.publishRemoteSnapshotProjection.bind(projectionRuntime);
      vi.spyOn(projectionRuntime, 'publishRemoteSnapshotProjection').mockImplementation(
        async (address, snapshot, previousSnapshot) => {
          if (address === original.address && snapshot.status === 'stopped') {
            stopProjectionEntered.open();
            await releaseProjection.pending;
          }
          return publish(address, snapshot, previousSnapshot);
        }
      );
      stopping = original.stop();
      await stopProjectionEntered.pending;
      // The old instance is already gone, but its teardown still owns the address.
      expect((await system.getSystemStats()).totalActors).toBe(totalActors - 1);
      expect(original.getSnapshot().status).toBe('stopped');
      await expect(system.spawn(makeBehavior(), { id: 'target' })).rejects.toThrow(
        'still stopping'
      );
      const unrelated = await system.spawn(makeBehavior(), { id: 'unrelated' });
      await expect(unrelated.ask({ type: 'READ' })).resolves.toBe('fresh');

      releaseProjection.open();
      await stopping;
      await expect(system.lookup(original.address)).resolves.toBeUndefined();
      const replacement = await system.spawn(makeBehavior(), { id: 'target' });
      expect(replacement.address).toBe(original.address);
      expect(await replacement.isAlive()).toBe(true);
      await expect(system.lookup(replacement.address)).resolves.toMatchObject({
        address: replacement.address,
      });
      expect(replacement.getSnapshot().status).toBe('running');
      await expect(replacement.ask({ type: 'READ' })).resolves.toBe('fresh');
    } finally {
      releaseProjection.open();
      await stopping;
      await system.stop();
    }
  });

  it('retires runtime lifecycle notices on system shutdown but dead-letters application mail', async () => {
    const { ActorSystemImpl, defineBehavior } = await fallbackRuntime();
    const system = new ActorSystemImpl({ nodeAddress: 'test-node' });
    await system.start();
    try {
      // Processed envelopes may be different objects from the original notices.
      system.registerGlobalInterceptor(
        { beforeSend: ({ message }) => ({ ...message }) },
        { id: 'clone-sends' }
      );
      const guardian = await system.lookup('actor://local/guardian');
      if (!guardian) throw new Error('Guardian was not started');
      const actor = await system.spawn(
        defineBehavior().onMessage(() => {}),
        { id: 'target' }
      );
      // Do not yield to a mailbox macrotask before stopping the system. An
      // ordinary enqueue is still application mail even with the same type
      // and recipient as a runtime lifecycle notice.
      await guardian.send({ type: 'SPAWN_CHILD' });
      await actor.send({ type: 'EMIT_SYSTEM_EVENT' });
      await system.stop();

      expect(deadLettersFor(system, guardian.address)).toEqual([
        { type: 'SPAWN_CHILD', reason: 'Actor stopped before delivery', attempts: 1 },
      ]);
      expect(deadLettersFor(system, actor.address)).toEqual([
        { type: 'EMIT_SYSTEM_EVENT', reason: 'Actor stopped before delivery', attempts: 1 },
      ]);
    } finally {
      await system.stop();
    }
  });

  it('tracks synchronous startup events when a machine actor starts', async () => {
    const { ActorSystemImpl, defineBehavior } = await fallbackRuntime();
    const system = new ActorSystemImpl({ nodeAddress: 'test-node' });
    await system.start();
    try {
      const machine = createMachine({
        initial: 'ready',
        entry: emit({ type: 'READY' }),
        states: { ready: {} },
      });
      const actor = await system.spawn(defineBehavior().withMachine(machine), { id: 'machine' });
      const registry = (system as unknown as { autoPublishingRegistry: AutoPublishingRegistry })
        .autoPublishingRegistry;
      expect(registry.getPublishableEvents(actor.address)).toEqual(
        expect.arrayContaining(['READY', 'xstate.transition'])
      );
    } finally {
      await system.stop();
    }
  });

  it.each([false, true])(
    'dead-letters both deferred and unclaimed mail after stop (respawn: %s)',
    async (respawn) => {
      const { ActorSystemImpl, defineBehavior, contexts } = await fallbackRuntime();
      const system = new ActorSystemImpl({ nodeAddress: 'test-node' });
      await system.start();
      const queuedTurn = vi.spyOn(contexts, 'safeRunAsync');
      const blockerEntered = gate();
      const releaseBlocker = gate();
      const blocker = contexts.safeRunAsync(
        contexts.createContext('actor://test-node/hold-context'),
        async () => {
          blockerEntered.open();
          await releaseBlocker.pending;
        }
      );
      try {
        await blockerEntered.pending;
        const originalHandler = vi.fn(() => ({ reply: 'stale' }));
        const replacementHandler = vi.fn(() => ({ reply: 'fresh' }));
        const target = await system.spawn(defineBehavior().onMessage(originalHandler), {
          id: 'target',
        });

        const askOutcome = expect(target.ask({ type: 'DEFERRED' }, 300)).rejects.toMatchObject({
          name: 'AskPatternTimeout',
        });
        // Observe the queued turn before stopping. Merely waiting for send() could
        // leave the message in the mailbox and would not exercise the context queue.
        await vi.waitFor(() => {
          expect(queuedTurn.mock.calls.some(([turn]) => turn.actorId === target.address)).toBe(
            true
          );
        });
        await target.send({ type: 'UNCLAIMED' });
        await target.stop();
        expect(target.getSnapshot().status).toBe('stopped');

        const replacement = respawn
          ? await system.spawn(defineBehavior().onMessage(replacementHandler), { id: 'target' })
          : undefined;
        releaseBlocker.open();
        await blocker;
        await askOutcome;

        expect(deadLettersFor(system, target.address)).toEqual([
          { type: 'UNCLAIMED', reason: 'Actor stopped before delivery', attempts: 1 },
          { type: 'DEFERRED', reason: 'Actor stopped before delivery', attempts: 1 },
        ]);
        expect(originalHandler).not.toHaveBeenCalled();
        expect(replacementHandler).not.toHaveBeenCalled();
        if (replacement) {
          expect(replacement.address).toBe(target.address);
          await expect(replacement.ask({ type: 'FRESH' })).resolves.toBe('fresh');
          expect(replacementHandler).toHaveBeenCalledTimes(1);
          expect(replacementHandler).toHaveBeenCalledWith(
            expect.objectContaining({ message: expect.objectContaining({ type: 'FRESH' }) })
          );
        } else {
          expect(target.getSnapshot().status).toBe('stopped');
        }
      } finally {
        releaseBlocker.open();
        await blocker;
        await system.stop();
      }
    }
  );

  it.each(['receive', 'start', 'failing start'] as const)(
    'checks the incarnation again after an async %s hook',
    async (pause) => {
      const { ActorSystemImpl, defineBehavior } = await fallbackRuntime();
      const system = new ActorSystemImpl({ nodeAddress: 'test-node' });
      await system.start();
      const hookEntered = gate();
      const releaseHook = gate();
      try {
        const originalHandler = vi.fn();
        const originalStart = vi.fn(async () => {
          if (pause !== 'receive') {
            hookEntered.open();
            await releaseHook.pending;
            if (pause === 'failing start') throw new Error('obsolete start failure');
          }
        });
        if (pause === 'receive') {
          system.registerGlobalInterceptor(
            {
              async beforeReceive({ message }) {
                if (message.type === 'STALE') {
                  hookEntered.open();
                  await releaseHook.pending;
                }
                return message;
              },
            },
            { id: 'pause-receive' }
          );
        }
        const target = await system.spawn(
          defineBehavior().onMessage(originalHandler).onStart(originalStart),
          { id: 'target' }
        );
        await target.send({ type: 'STALE' });
        await hookEntered.pending;
        await target.stop();
        expect(target.getSnapshot().status).toBe('stopped');

        const replacementStart = vi.fn();
        const replacement = await system.spawn(
          defineBehavior()
            .withContext({ owner: 'replacement' })
            .onMessage(({ context }) => ({ reply: context.owner }))
            .onStart(replacementStart),
          { id: 'target', supervision: { strategy: 'stop' } }
        );
        releaseHook.open();

        await expect(replacement.ask({ type: 'FRESH' }, 1_000)).resolves.toBe('replacement');
        expect(originalHandler).not.toHaveBeenCalled();
        expect(originalStart).toHaveBeenCalledTimes(pause === 'receive' ? 0 : 1);
        expect(replacementStart).toHaveBeenCalledTimes(1);
        expect(replacement.getSnapshot().status).toBe('running');
        await vi.waitFor(async () => {
          expect(await replacement.getStats()).toMatchObject({
            messagesReceived: 1,
            messagesProcessed: 1,
            errors: 0,
          });
        });
        expect(deadLettersFor(system, target.address)).toEqual([
          { type: 'STALE', reason: 'Actor stopped before delivery', attempts: 1 },
        ]);
      } finally {
        releaseHook.open();
        await system.stop();
      }
    }
  );

  it('allows an entered handler to reply without publishing stale state or events', async () => {
    const { ActorSystemImpl, defineBehavior } = await fallbackRuntime();
    const system = new ActorSystemImpl({ nodeAddress: 'test-node' });
    await system.start();
    const handlerEntered = gate();
    const releaseHandler = gate();
    try {
      const target = await system.spawn(
        defineBehavior()
          .withContext({ owner: 'original' })
          .onMessage(async () => {
            handlerEntered.open();
            await releaseHandler.pending;
            return {
              context: { owner: 'obsolete state' },
              emit: [{ type: 'LATE_EVENT' }],
              reply: 'already entered',
            };
          }),
        { id: 'target' }
      );
      const response = expect(target.ask({ type: 'ENTER' }, 1_000)).resolves.toBe(
        'already entered'
      );
      await handlerEntered.pending;
      await target.stop();

      const replacement = await system.spawn(
        defineBehavior()
          .withContext({ owner: 'replacement' })
          .onMessage(({ context }) => ({ reply: context.owner })),
        { id: 'target' }
      );
      const staleEvent = vi.fn();
      const unsubscribe = replacement.subscribeEvent?.(staleEvent, { types: ['LATE_EVENT'] });
      releaseHandler.open();
      await response;
      await expect(replacement.ask({ type: 'FRESH' }, 1_000)).resolves.toBe('replacement');

      expect(staleEvent).not.toHaveBeenCalled();
      expect(replacement.getSnapshot().context).toEqual({ owner: 'replacement' });
      expect(deadLettersFor(system, target.address)).toEqual([]);
      await vi.waitFor(async () => {
        expect(await replacement.getStats()).toMatchObject({
          messagesReceived: 1,
          messagesProcessed: 1,
          errors: 0,
        });
      });
      unsubscribe?.();
    } finally {
      releaseHandler.open();
      await system.stop();
    }
  });

  it('does not supervise a replacement when an old failure finishes unwinding', async () => {
    const { ActorSystemImpl, defineBehavior } = await fallbackRuntime();
    const system = new ActorSystemImpl({ nodeAddress: 'test-node' });
    await system.start();
    const errorHookEntered = gate();
    const releaseErrorHook = gate();
    try {
      system.registerGlobalInterceptor(
        {
          async onError({ message }) {
            if (message.type === 'FAIL') {
              errorHookEntered.open();
              await releaseErrorHook.pending;
            }
          },
        },
        { id: 'pause-error-hook' }
      );
      const original = await system.spawn(
        defineBehavior().onMessage(() => {
          throw new Error('old handler failure');
        }),
        { id: 'target' }
      );
      await original.send({ type: 'FAIL' });
      await errorHookEntered.pending;
      await original.stop();

      const replacement = await system.spawn(
        defineBehavior().onMessage(() => ({ reply: 'replacement' })),
        { id: 'target', supervision: { strategy: 'stop' } }
      );
      const fresh = expect(replacement.ask({ type: 'FIRST' }, 1_000)).resolves.toBe('replacement');
      releaseErrorHook.open();
      await fresh;
      await expect(replacement.ask({ type: 'SECOND' }, 1_000)).resolves.toBe('replacement');
      expect(replacement.getSnapshot().status).toBe('running');
      expect(deadLettersFor(system, original.address)).toEqual([]);
    } finally {
      releaseErrorHook.open();
      await system.stop();
    }
  });

  it('binds typed nested asks to the caller while unrelated host asks stay queued', async () => {
    const { ActorSystemImpl, defineBehavior, contexts } = await fallbackRuntime();
    const system = new ActorSystemImpl({ nodeAddress: 'test-node' });
    await system.start();
    const queuedTurn = vi.spyOn(contexts, 'safeRunAsync');
    const parentEntered = gate();
    const allowChild = gate();
    const childFinished = gate();
    const releaseParent = gate();
    try {
      type Read = ActorRequest<{ type: 'READ'; label: string }, { actor?: string; label: string }>;
      type Count = { type: 'COUNT' };
      const child = await system.spawn(
        defineBehavior<Read | Count>().onMessages({
          READ: ({ message }) => ({
            reply: { actor: contexts.getCurrentActorId(), label: message.label },
          }),
          COUNT: () => ({ reply: 42 }),
        }),
        { id: 'child' }
      );
      const unrelatedHandler = vi.fn(() => ({ reply: contexts.getCurrentActorId() }));
      const unrelated = await system.spawn(defineBehavior().onMessage(unrelatedHandler), {
        id: 'unrelated',
      });
      const parent = await system.spawn(
        defineBehavior().onMessage(async (params) => {
          const { ask } = params;
          expectTypeOf(ask).toEqualTypeOf<typeof runtimeAsk>();
          expectTypeOf<Parameters<ActorBehavior['onMessage']>[0]['ask']>().toEqualTypeOf<
            typeof runtimeAsk
          >();
          expectTypeOf(params).not.toHaveProperty('dependencies');
          const invalidCommands = () => {
            // @ts-expect-error This command is not part of the target actor's protocol.
            void ask(child, { type: 'START' });
            // @ts-expect-error The target actor requires a label for READ.
            void ask(child, { type: 'READ' });
          };
          expectTypeOf(invalidCommands).toBeFunction();
          const current = contexts.getCurrentContext();
          parentEntered.open();
          await allowChild.pending;
          const reply = await ask(child, { type: 'READ', label: 'child result' }, 1_000);
          expectTypeOf(reply).toEqualTypeOf<{ actor: string | undefined; label: string }>();
          const count = await ask(child, { type: 'COUNT' }, 1_000);
          expectTypeOf(count).toEqualTypeOf<number>();
          const restored = contexts.getCurrentContext() === current;
          childFinished.open();
          await releaseParent.pending;
          return { reply: { ...reply, count, restored } };
        }),
        { id: 'parent' }
      );
      const parentReply = expect(parent.ask({ type: 'START' }, 2_000)).resolves.toEqual({
        actor: child.address,
        label: 'child result',
        count: 42,
        restored: true,
      });
      await parentEntered.pending;
      const hostReply = expect(unrelated.ask({ type: 'HOST' }, 2_000)).resolves.toBe(
        unrelated.address
      );
      await vi.waitFor(() => {
        expect(queuedTurn.mock.calls.some(([turn]) => turn.actorId === unrelated.address)).toBe(
          true
        );
      });
      allowChild.open();
      await childFinished.pending;
      expect(unrelatedHandler).not.toHaveBeenCalled();
      releaseParent.open();
      await Promise.all([parentReply, hostReply]);
    } finally {
      allowChild.open();
      releaseParent.open();
      await system.stop();
    }
  });
});
