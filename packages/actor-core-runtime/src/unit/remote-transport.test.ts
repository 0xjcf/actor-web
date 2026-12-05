import { afterEach, describe, expect, it, vi } from 'vitest';
import { setup } from 'xstate';
import type { ActorAddress, ActorMessage } from '../actor-system.js';
import { ActorSystemImpl } from '../actor-system-impl.js';
import { createActorSource } from '../integration/actor-source.js';
import { Logger } from '../logger.js';
import type { DeadLetter } from '../messaging/dead-letter-queue.js';
import { createRuntimeNodeIdentity } from '../runtime-transport-contract.js';
import {
  createInMemoryMessageTransportNetwork,
  type InMemoryTransportFrame,
} from '../testing/in-memory-message-transport.js';
import { defineBehavior } from '../unified-actor-builder.js';

type CheckoutMessage =
  | { type: 'SUBMIT'; orderId: string }
  | { type: 'RESET' }
  | { type: 'GET_COUNT' };

type CheckoutEvent = { type: 'CHECKOUT_SUBMITTED'; orderId: string } | { type: 'CHECKOUT_RESET' };

interface CheckoutContext {
  submittedOrders: string[];
  lastSubmittedOrderId: string | null;
}

const checkoutMachine = setup({
  types: {
    context: {} as CheckoutContext,
    events: {} as CheckoutMessage,
    emitted: {} as CheckoutEvent,
  },
}).createMachine({
  id: 'transport-checkout',
  initial: 'ready',
  context: {
    submittedOrders: [],
    lastSubmittedOrderId: null,
  },
  states: {
    ready: {
      on: {
        SUBMIT: {
          target: 'submitted',
        },
      },
    },
    submitted: {
      on: {
        SUBMIT: {
          target: 'submitted',
        },
        RESET: {
          target: 'ready',
        },
      },
    },
  },
});

function createCheckoutBehavior() {
  return defineBehavior<CheckoutMessage>()
    .withMachine(checkoutMachine)
    .onMessage(({ context, message }) => {
      if (message.type === 'GET_COUNT') {
        return {
          reply: context.submittedOrders.length,
        };
      }

      if (message.type === 'SUBMIT') {
        return {
          context: {
            submittedOrders: [...context.submittedOrders, message.orderId],
            lastSubmittedOrderId: message.orderId,
          },
          emit: [{ type: 'CHECKOUT_SUBMITTED', orderId: message.orderId }],
        };
      }

      return {
        context: {
          submittedOrders: [],
          lastSubmittedOrderId: null,
        },
        emit: [{ type: 'CHECKOUT_RESET' }],
      };
    })
    .build();
}

function nextTick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) {
      return;
    }

    await nextTick();
  }

  throw new Error(message);
}

async function waitForRemoteCount(
  actor: { ask<TResponse>(message: ActorMessage): Promise<TResponse> },
  expectedCount: number,
  message: string
): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if ((await actor.ask<number>({ type: 'GET_COUNT' } as ActorMessage)) === expectedCount) {
      return;
    }

    await nextTick();
  }

  throw new Error(message);
}

describe('remote runtime transport', () => {
  let localSystem: ActorSystemImpl | undefined;
  let relaySystem: ActorSystemImpl | undefined;
  let remoteSystem: ActorSystemImpl | undefined;

  afterEach(async () => {
    await Promise.allSettled([localSystem?.stop(), relaySystem?.stop(), remoteSystem?.stop()]);
    localSystem = undefined;
    relaySystem = undefined;
    remoteSystem = undefined;
  });

  async function bootRemoteCheckout() {
    const network = createInMemoryMessageTransportNetwork();
    const localTransport = network.createTransport('node-a');
    const local = new ActorSystemImpl({ nodeAddress: 'node-a', transport: localTransport });
    const remote = new ActorSystemImpl({
      nodeAddress: 'node-b',
      transport: network.createTransport('node-b'),
    });
    localSystem = local;
    remoteSystem = remote;
    await Promise.all([local.start(), remote.start()]);
    const checkout = await remote.spawn(createCheckoutBehavior(), { id: 'remote-checkout' });
    await local.join(['node-b']);
    const ref = await local.lookup<CheckoutContext, CheckoutMessage>(checkout.address);
    if (!ref) throw new Error('Expected remote ref after directory sync');
    return {
      checkout,
      local,
      localTransport,
      ref,
      remote,
      // biome-ignore lint/complexity/useLiteralKeys: inspect private correlation state in tests
      pendingRequests: () => local['correlationManager'].getPendingRequestCount(),
    };
  }

  it('returns the transport error for a failed remote ask without leaking its response rejection', async () => {
    const { localTransport, pendingRequests, ref } = await bootRemoteCheckout();
    const send = localTransport.send.bind(localTransport);
    const transportError = new Error('Injected ask transport write failure');
    localTransport.send = (destination, message) => {
      if (message.type === '__runtime.remote.ask.request') {
        localTransport.send = send;
        return Promise.reject(transportError);
      }
      return send(destination, message);
    };

    await expect(ref.ask<number>({ type: 'GET_COUNT' })).rejects.toBe(transportError);
    expect(pendingRequests()).toBe(0);
    await nextTick(); // Give the runner a turn to report any unhandled rejection.
    await expect(ref.ask<number>({ type: 'GET_COUNT' })).resolves.toBe(0);
  });

  it('rejects a remote ask at its deadline even while the transport write is pending', async () => {
    const { localTransport, pendingRequests, ref } = await bootRemoteCheckout();
    const send = localTransport.send.bind(localTransport);
    let finishWrite: (() => void) | undefined;
    localTransport.send = (destination, message) =>
      message.type === '__runtime.remote.ask.request'
        ? new Promise<void>((_resolve, reject) => {
            finishWrite = () => reject(new Error('Injected late write failure'));
          })
        : send(destination, message);

    vi.useFakeTimers();
    const result = ref.ask<number>({ type: 'GET_COUNT' }, 25).catch((error: unknown) => error);
    try {
      await vi.advanceTimersByTimeAsync(25);
      expect(finishWrite).toBeDefined();
      const outcome = await Promise.race([result, Promise.resolve('still waiting for write')]);
      expect(outcome).toBeInstanceOf(Error);
      expect(String(outcome)).toMatch(/timed out.*configured: 25ms/);
      expect(pendingRequests()).toBe(0);
    } finally {
      finishWrite?.();
      vi.useRealTimers();
      await result;
      await nextTick(); // A late transport rejection must also be observed.
    }
  });

  it('logs failed projection subscriptions and replays active listeners on reconnect', async () => {
    const { checkout, local, localTransport, ref, remote } = await bootRemoteCheckout();
    const send = localTransport.send.bind(localTransport);
    const subscriptionTypes = [
      '__runtime.remote.snapshot.subscribe',
      '__runtime.remote.event.subscribe',
    ];
    const failedTypes = new Set(subscriptionTypes);
    localTransport.send = (destination, message) =>
      failedTypes.delete(message.type)
        ? Promise.reject(new Error(`Injected write failure for ${message.type}`))
        : send(destination, message);
    const warn = vi.spyOn(Logger, 'warn');
    const snapshots: number[] = [];
    const events: string[] = [];
    const offSnapshot = ref.subscribeSnapshot((snapshot) =>
      snapshots.push(snapshot.context.submittedOrders.length)
    );
    const offEvent = ref.subscribeEvent((event) => events.push(event.type));
    try {
      await nextTick();
      expect(failedTypes.size).toBe(0);
      for (const type of subscriptionTypes) {
        expect(warn).toHaveBeenCalledWith(
          expect.any(String),
          'Remote projection subscription send failed',
          expect.objectContaining({ address: ref.address, type })
        );
      }

      await localTransport.disconnect('node-b');
      await waitFor(() => ref.getTransportStatus().state === 'disconnected', 'Expected disconnect');
      await localTransport.connect('node-b');
      await waitFor(() => ref.getTransportStatus().state === 'connected', 'Expected reconnect');

      await checkout.send({ type: 'SUBMIT', orderId: 'after-reconnect' });
      await remote.flush();
      await local.flush();
      expect(snapshots).toContain(1);
      expect(events).toEqual(['CHECKOUT_SUBMITTED']);
    } finally {
      offSnapshot();
      offEvent();
      warn.mockRestore();
    }
  });

  it('supports late-connect directory sync and remote actor parity over transport', async () => {
    const network = createInMemoryMessageTransportNetwork();
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: network.createTransport('node-a'),
    });
    remoteSystem = new ActorSystemImpl({
      nodeAddress: 'node-b',
      transport: network.createTransport('node-b'),
    });
    await Promise.all([localSystem.start(), remoteSystem.start()]);

    const remoteActor = await remoteSystem.spawn(createCheckoutBehavior(), {
      id: 'remote-checkout',
    });

    await localSystem.join(['node-b']);

    const remoteRef = await localSystem.lookup<CheckoutContext, CheckoutMessage>(
      remoteActor.address
    );
    expect(remoteRef).toBeDefined();
    if (!remoteRef) {
      throw new Error('Expected remote ref after directory sync');
    }

    const source = createActorSource<CheckoutContext, CheckoutMessage, CheckoutEvent>(remoteRef);
    const snapshots: Array<{ phase: string; count: number; status: string }> = [];
    const events: string[] = [];
    const statuses: string[] = [];
    const unsubscribeSnapshot = source.subscribe((snapshot) => {
      snapshots.push({
        phase: snapshot.phase,
        count: snapshot.context.submittedOrders.length,
        status: snapshot.status,
      });
    });
    const unsubscribeEvent = source.subscribeEvent((event) => {
      events.push(`${event.type}:${'orderId' in event ? event.orderId : 'reset'}`);
    });
    const unsubscribeStatus = source.subscribeTransportStatus((status) => {
      statuses.push(status.state);
    });

    await source.send({ type: 'SUBMIT', orderId: 'order-1' });
    await remoteSystem.flush();
    await localSystem.flush();

    const count = await source.ask<number>({ type: 'GET_COUNT' });
    const stats = await remoteRef.getStats();
    await remoteRef.stop();
    await remoteSystem.flush();
    await localSystem.flush();

    unsubscribeStatus();
    unsubscribeEvent();
    unsubscribeSnapshot();

    expect(count).toBe(1);
    expect(stats.messagesProcessed).toBeGreaterThan(0);
    expect(source.snapshot().status).toBe('stopped');
    expect(source.transportStatus().state).toBe('connected');
    expect(statuses).toContain('connected');
    expect(snapshots).toEqual([
      { phase: 'active', count: 0, status: 'running' },
      { phase: 'active', count: 1, status: 'running' },
      { phase: 'active', count: 1, status: 'running' },
      { phase: 'active', count: 1, status: 'stopped' },
    ]);
    expect(events).toEqual(['CHECKOUT_SUBMITTED:order-1']);
  });

  it('supports remote actor parity over handshake-backed in-memory transport', async () => {
    const network = createInMemoryMessageTransportNetwork();
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: network.createTransport('node-a', {
        handshake: true,
        identity: createRuntimeNodeIdentity({
          nodeAddress: 'node-a',
          nodeId: 'node-a-id',
          incarnation: 'boot-a',
        }),
      }),
    });
    remoteSystem = new ActorSystemImpl({
      nodeAddress: 'node-b',
      transport: network.createTransport('node-b', {
        handshake: true,
        identity: createRuntimeNodeIdentity({
          nodeAddress: 'node-b',
          nodeId: 'node-b-id',
          incarnation: 'boot-b',
        }),
      }),
    });
    await Promise.all([localSystem.start(), remoteSystem.start()]);

    const remoteActor = await remoteSystem.spawn(createCheckoutBehavior(), {
      id: 'handshake-checkout',
    });

    await localSystem.join(['node-b']);

    const remoteRef = await localSystem.lookup<CheckoutContext, CheckoutMessage>(
      remoteActor.address
    );
    if (!remoteRef) {
      throw new Error('Expected remote ref after handshake-backed directory sync');
    }

    await remoteRef.send({ type: 'SUBMIT', orderId: 'order-handshake' });
    await remoteSystem.flush();
    await localSystem.flush();

    await expect(remoteRef.ask<number>({ type: 'GET_COUNT' })).resolves.toBe(1);
  });

  it('reports disconnected, replaying, and connected during transport reconnect', async () => {
    const network = createInMemoryMessageTransportNetwork();
    const localTransport = network.createTransport('node-a');
    const remoteTransport = network.createTransport('node-b');
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: localTransport,
    });
    remoteSystem = new ActorSystemImpl({
      nodeAddress: 'node-b',
      transport: remoteTransport,
    });
    await Promise.all([localSystem.start(), remoteSystem.start()]);

    const remoteActor = await remoteSystem.spawn(createCheckoutBehavior(), {
      id: 'reconnect-checkout',
    });

    await localSystem.join(['node-b']);

    const remoteRef = await localSystem.lookup<CheckoutContext, CheckoutMessage>(
      remoteActor.address
    );
    if (!remoteRef) {
      throw new Error('Expected remote ref for reconnect test');
    }

    const source = createActorSource<CheckoutContext, CheckoutMessage, CheckoutEvent>(remoteRef);
    const statuses: string[] = [];
    const events: string[] = [];
    const unsubscribeStatus = source.subscribeTransportStatus((status) => {
      statuses.push(status.state);
    });
    const unsubscribeEvent = source.subscribeEvent((event) => {
      events.push(event.type);
    });
    const unsubscribeSnapshot = source.subscribe(() => {});

    await source.send({ type: 'SUBMIT', orderId: 'order-2' });
    await remoteSystem.flush();
    await localSystem.flush();

    await localTransport.disconnect('node-b');
    await waitFor(
      () => source.transportStatus().state === 'disconnected',
      'Expected disconnected transport state'
    );

    await localTransport.connect('node-b');
    await waitFor(
      () => source.transportStatus().state === 'connected',
      'Expected reconnected transport state'
    );

    unsubscribeSnapshot();
    unsubscribeEvent();
    unsubscribeStatus();

    expect(statuses).toContain('disconnected');
    expect(statuses).toContain('replaying');
    expect(statuses[statuses.length - 1]).toBe('connected');
    expect(events).toEqual(['CHECKOUT_SUBMITTED']);
  });

  it('marks the remote projection degraded when sequence gaps are detected', async () => {
    const network = createInMemoryMessageTransportNetwork();
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: network.createTransport('node-a'),
    });
    remoteSystem = new ActorSystemImpl({
      nodeAddress: 'node-b',
      transport: network.createTransport('node-b'),
    });
    await Promise.all([localSystem.start(), remoteSystem.start()]);

    const remoteActor = await remoteSystem.spawn(createCheckoutBehavior(), {
      id: 'gap-checkout',
    });

    await localSystem.join(['node-b']);

    const remoteRef = await localSystem.lookup<CheckoutContext, CheckoutMessage>(
      remoteActor.address
    );
    if (!remoteRef) {
      throw new Error('Expected remote ref for gap test');
    }

    const source = createActorSource<CheckoutContext, CheckoutMessage, CheckoutEvent>(remoteRef);
    const statuses: string[] = [];
    const unsubscribeStatus = source.subscribeTransportStatus((status) => {
      statuses.push(status.state);
    });
    const unsubscribeSnapshot = source.subscribe(() => {});

    network.dropNextMessage((frame: InMemoryTransportFrame) => {
      return (
        frame.destination === 'node-a' && frame.message.type === '__runtime.remote.snapshot.update'
      );
    });

    await source.send({ type: 'SUBMIT', orderId: 'order-gap-1' });
    await remoteSystem.flush();
    await localSystem.flush();

    await source.send({ type: 'SUBMIT', orderId: 'order-gap-2' });
    await remoteSystem.flush();
    await localSystem.flush();

    unsubscribeSnapshot();
    unsubscribeStatus();

    expect(source.transportStatus().state).toBe('degraded');
    expect(statuses).toContain('degraded');
  });

  it('contains runtime protocol failures when the error reply cannot be delivered', async () => {
    const network = createInMemoryMessageTransportNetwork();
    const remoteTransport = network.createTransport('node-b');
    remoteSystem = new ActorSystemImpl({
      nodeAddress: 'node-b',
      transport: remoteTransport,
    });
    await remoteSystem.start();

    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      // A peer that never completed a connection asks for an actor that does
      // not exist: the ask fails AND the error reply cannot be sent back, so
      // both legs of the handler reject. Neither may escape the subscription.
      const deliver = (
        remoteTransport as unknown as {
          deliver(event: { source: string; message: ActorMessage }): void;
        }
      ).deliver.bind(remoteTransport);

      deliver({
        source: 'node-ghost',
        message: {
          type: '__runtime.remote.ask.request',
          requestId: 'ghost-req-1',
          // The wire address IS the branded path string under the opaque model.
          address: 'actor://node-b/missing-actor',
          message: { type: 'PING', _timestamp: Date.now(), _version: '1.0.0' },
          timeout: 50,
          _timestamp: Date.now(),
          _version: '1.0.0',
        } as unknown as ActorMessage,
      });

      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });

      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('rejects remote delivery attempts for node-private local addresses', async () => {
    const network = createInMemoryMessageTransportNetwork();
    const localTransport = network.createTransport('node-a');
    network.createTransport('node-b');
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: localTransport,
    });

    const sent: Array<{ destination: string; message: ActorMessage }> = [];
    const realSend = localTransport.send.bind(localTransport);
    localTransport.send = async (destination: string, message: ActorMessage) => {
      sent.push({ destination, message });
      return realSend(destination, message);
    };

    await localSystem.start();
    await localTransport.connect('node-b');

    const deliverRemote = (
      localSystem as unknown as {
        deliverMessageRemote(
          location: string,
          address: ActorAddress,
          message: ActorMessage
        ): Promise<void>;
      }
    ).deliverMessageRemote.bind(localSystem);

    await expect(
      deliverRemote(
        'node-b',
        'actor://local/remote-shadow' as ActorAddress,
        {
          type: 'PING',
          _timestamp: Date.now(),
          _version: '1.0.0',
        } as ActorMessage
      )
    ).rejects.toThrow(/node-private local address/i);

    expect(sent.filter((frame) => frame.message.type === '__runtime.remote.send')).toHaveLength(0);
  });

  it('uses a configured next-hop router before sending remote delivery frames', async () => {
    const network = createInMemoryMessageTransportNetwork();
    const localTransport = network.createTransport('node-a');
    network.createTransport('node-b');
    network.createTransport('node-relay');
    const routerCalls: Array<{
      location: string;
      address: ActorAddress;
      connectedNodes: readonly string[];
    }> = [];
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: localTransport,
      router: {
        resolveNextHop: async (location, address, connectedNodes) => {
          routerCalls.push({ location, address, connectedNodes });
          return 'node-relay';
        },
      },
    });

    const sent: Array<{ destination: string; message: ActorMessage }> = [];
    const realSend = localTransport.send.bind(localTransport);
    localTransport.send = async (destination: string, message: ActorMessage) => {
      sent.push({ destination, message });
      return realSend(destination, message);
    };

    await localSystem.start();
    await localTransport.connect('node-relay');

    const deliverRemote = (
      localSystem as unknown as {
        deliverMessageRemote(
          location: string,
          address: ActorAddress,
          message: ActorMessage
        ): Promise<void>;
      }
    ).deliverMessageRemote.bind(localSystem);

    const targetAddress = 'actor://node-b/mesh-target' as ActorAddress;
    await deliverRemote('node-b', targetAddress, {
      type: 'PING',
      _timestamp: Date.now(),
      _version: '1.0.0',
    } as ActorMessage);

    expect(routerCalls).toEqual([
      {
        location: 'node-b',
        address: targetAddress,
        connectedNodes: ['node-relay'],
      },
    ]);
    const remoteSendFrames = sent.filter((frame) => frame.message.type === '__runtime.remote.send');
    expect(remoteSendFrames).toHaveLength(1);
    expect(remoteSendFrames[0]).toMatchObject({
      destination: 'node-relay',
      message: { address: targetAddress },
    });
  });

  it('dead-letters remote delivery failures from the routing hook', async () => {
    const network = createInMemoryMessageTransportNetwork();
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: network.createTransport('node-a'),
      router: {
        resolveNextHop: async () => {
          throw new Error('router unavailable');
        },
      },
    });

    await localSystem.start();

    const targetAddress = 'actor://node-b/mesh-target' as ActorAddress;
    await (
      localSystem as unknown as {
        directory: {
          register(address: ActorAddress, location: string): Promise<void>;
        };
      }
    ).directory.register(targetAddress, 'node-b');

    await localSystem.enqueueMessage(targetAddress, {
      type: 'PING',
      _timestamp: Date.now(),
      _version: '1.0.0',
    } as ActorMessage);

    const deadLetters = (
      localSystem as unknown as {
        deadLetterQueue: { getAll(): ReadonlyArray<DeadLetter> };
      }
    ).deadLetterQueue.getAll();

    expect(deadLetters).toEqual([
      expect.objectContaining({
        message: expect.objectContaining({ type: 'PING' }),
        reason: 'Remote delivery failed',
      }),
    ]);
  });

  it('propagates opaque route tokens across relayed remote delivery frames', async () => {
    const network = createInMemoryMessageTransportNetwork();
    const localTransport = network.createTransport('node-a');
    const relayTransport = network.createTransport('node-relay');
    const aToRelayToken = {
      visitedNodes: ['node-a', 'node-relay'],
      hopLimit: 1,
    };
    const relayToTargetToken = {
      visitedNodes: ['node-a', 'node-relay', 'node-b'],
      hopLimit: 0,
    };
    const relayRouterCalls: unknown[] = [];
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: localTransport,
      router: {
        resolveNextHop: async () => ({
          nextHop: 'node-relay',
          routeToken: aToRelayToken,
        }),
      },
    });
    relaySystem = new ActorSystemImpl({
      nodeAddress: 'node-relay',
      transport: relayTransport,
      router: {
        resolveNextHop: async (_location, _address, _connectedNodes, routeToken?: unknown) => {
          relayRouterCalls.push(routeToken);
          return {
            nextHop: 'node-b',
            routeToken: relayToTargetToken,
          };
        },
      },
    });
    remoteSystem = new ActorSystemImpl({
      nodeAddress: 'node-b',
      transport: network.createTransport('node-b'),
    });

    const localSent: Array<{ destination: string; message: ActorMessage }> = [];
    const relaySent: Array<{ destination: string; message: ActorMessage }> = [];
    const realLocalSend = localTransport.send.bind(localTransport);
    const realRelaySend = relayTransport.send.bind(relayTransport);
    localTransport.send = async (destination: string, message: ActorMessage) => {
      localSent.push({ destination, message });
      if (destination === 'node-relay') {
        return;
      }

      return realLocalSend(destination, message);
    };
    relayTransport.send = async (destination: string, message: ActorMessage) => {
      relaySent.push({ destination, message });
      return realRelaySend(destination, message);
    };

    await Promise.all([localSystem.start(), relaySystem.start(), remoteSystem.start()]);

    const remoteActor = await remoteSystem.spawn(createCheckoutBehavior(), {
      id: 'mesh-target',
    });

    await relaySystem.join(['node-b']);

    const deliverRemote = (
      localSystem as unknown as {
        deliverMessageRemote(
          location: string,
          address: ActorAddress,
          message: ActorMessage
        ): Promise<void>;
      }
    ).deliverMessageRemote.bind(localSystem);
    await deliverRemote('node-b', remoteActor.address, {
      type: 'SUBMIT',
      orderId: 'order-mesh',
    } as ActorMessage);
    const relayInboundFrame = localSent.find(
      (frame) =>
        frame.destination === 'node-relay' && frame.message.type === '__runtime.remote.send'
    );
    expect(relayInboundFrame).toMatchObject({
      destination: 'node-relay',
      message: {
        type: '__runtime.remote.send',
        address: remoteActor.address,
        routeToken: aToRelayToken,
      },
    });

    const relayDeliver = (
      relayTransport as unknown as {
        deliver(event: { source: string; message: ActorMessage }): void;
      }
    ).deliver.bind(relayTransport);
    relayDeliver({
      source: 'node-a',
      message: relayInboundFrame?.message as ActorMessage,
    });
    await Promise.all([relaySystem.flush(), remoteSystem.flush()]);

    await waitFor(() => relayRouterCalls.length === 1, 'Expected relay router to receive a token');
    await waitForRemoteCount(remoteActor, 1, 'Expected remote actor to receive the relayed send');
    expect(relayRouterCalls).toEqual([aToRelayToken]);
    expect(localSent).toContainEqual(
      expect.objectContaining({
        destination: 'node-relay',
        message: expect.objectContaining({
          type: '__runtime.remote.send',
          address: remoteActor.address,
          routeToken: aToRelayToken,
        }),
      })
    );
    expect(relaySent).toContainEqual(
      expect.objectContaining({
        destination: 'node-b',
        message: expect.objectContaining({
          type: '__runtime.remote.send',
          address: remoteActor.address,
          routeToken: relayToTargetToken,
        }),
      })
    );
  });

  it('fails closed when a relayed route token is hop-limit exhausted', async () => {
    const network = createInMemoryMessageTransportNetwork();
    const localTransport = network.createTransport('node-a');
    const relayTransport = network.createTransport('node-relay');
    remoteSystem = new ActorSystemImpl({
      nodeAddress: 'node-b',
      transport: network.createTransport('node-b'),
    });
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: localTransport,
      router: {
        resolveNextHop: async () => ({
          nextHop: 'node-relay',
          routeToken: {
            visitedNodes: ['node-a', 'node-relay'],
            hopLimit: 0,
          },
        }),
      },
    });
    relaySystem = new ActorSystemImpl({
      nodeAddress: 'node-relay',
      transport: relayTransport,
      router: {
        resolveNextHop: async (_location, _address, _connectedNodes, routeToken?: unknown) => {
          const token = routeToken as { hopLimit?: number } | undefined;
          if ((token?.hopLimit ?? 0) <= 0) {
            throw new Error('hop-limit-exhausted');
          }

          return 'node-b';
        },
      },
    });

    const localSent: Array<{ destination: string; message: ActorMessage }> = [];
    const relaySent: Array<{ destination: string; message: ActorMessage }> = [];
    const realLocalSend = localTransport.send.bind(localTransport);
    const realRelaySend = relayTransport.send.bind(relayTransport);
    localTransport.send = async (destination: string, message: ActorMessage) => {
      localSent.push({ destination, message });
      if (destination === 'node-relay') {
        return;
      }

      return realLocalSend(destination, message);
    };
    relayTransport.send = async (destination: string, message: ActorMessage) => {
      relaySent.push({ destination, message });
      return realRelaySend(destination, message);
    };

    await Promise.all([localSystem.start(), relaySystem.start(), remoteSystem.start()]);
    const remoteActor = await remoteSystem.spawn(createCheckoutBehavior(), {
      id: 'mesh-hop-limit',
    });

    await relaySystem.join(['node-b']);

    const deliverRemote = (
      localSystem as unknown as {
        deliverMessageRemote(
          location: string,
          address: ActorAddress,
          message: ActorMessage
        ): Promise<void>;
      }
    ).deliverMessageRemote.bind(localSystem);
    await deliverRemote('node-b', remoteActor.address, {
      type: 'SUBMIT',
      orderId: 'order-hop-limit',
    } as ActorMessage);
    const relayInboundFrame = localSent.find(
      (frame) =>
        frame.destination === 'node-relay' && frame.message.type === '__runtime.remote.send'
    );
    expect(relayInboundFrame).toMatchObject({
      destination: 'node-relay',
      message: {
        type: '__runtime.remote.send',
        address: remoteActor.address,
        routeToken: {
          visitedNodes: ['node-a', 'node-relay'],
          hopLimit: 0,
        },
      },
    });
    const relayDeliver = (
      relayTransport as unknown as {
        deliver(event: { source: string; message: ActorMessage }): void;
      }
    ).deliver.bind(relayTransport);
    relayDeliver({
      source: 'node-a',
      message: relayInboundFrame?.message as ActorMessage,
    });
    await Promise.all([relaySystem.flush(), remoteSystem.flush()]);

    const deadLetters = (
      relaySystem as unknown as {
        deadLetterQueue: { getAll(): ReadonlyArray<DeadLetter> };
      }
    ).deadLetterQueue;
    await waitFor(
      () => deadLetters.getAll().length === 1,
      'Expected relay dead-letter queue to record hop-limit exhaustion'
    );
    expect(relaySent).not.toContainEqual(
      expect.objectContaining({
        destination: 'node-b',
        message: expect.objectContaining({ type: '__runtime.remote.send' }),
      })
    );
    expect(deadLetters.getAll()).toEqual([
      expect.objectContaining({
        message: expect.objectContaining({ type: 'SUBMIT', orderId: 'order-hop-limit' }),
        reason: 'Remote delivery failed',
      }),
    ]);
  });

  it('fails closed when a relayed route token would revisit the target node', async () => {
    const network = createInMemoryMessageTransportNetwork();
    const localTransport = network.createTransport('node-a');
    const relayTransport = network.createTransport('node-relay');
    remoteSystem = new ActorSystemImpl({
      nodeAddress: 'node-b',
      transport: network.createTransport('node-b'),
    });
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: localTransport,
      router: {
        resolveNextHop: async () => ({
          nextHop: 'node-relay',
          routeToken: {
            visitedNodes: ['node-a', 'node-b'],
            hopLimit: 2,
          },
        }),
      },
    });
    relaySystem = new ActorSystemImpl({
      nodeAddress: 'node-relay',
      transport: relayTransport,
      router: {
        resolveNextHop: async (_location, _address, _connectedNodes, routeToken?: unknown) => {
          const token = routeToken as { visitedNodes?: readonly string[] } | undefined;
          if (token?.visitedNodes?.includes('node-b')) {
            throw new Error('route-loop');
          }

          return 'node-b';
        },
      },
    });

    const localSent: Array<{ destination: string; message: ActorMessage }> = [];
    const relaySent: Array<{ destination: string; message: ActorMessage }> = [];
    const realLocalSend = localTransport.send.bind(localTransport);
    const realRelaySend = relayTransport.send.bind(relayTransport);
    localTransport.send = async (destination: string, message: ActorMessage) => {
      localSent.push({ destination, message });
      if (destination === 'node-relay') {
        return;
      }

      return realLocalSend(destination, message);
    };
    relayTransport.send = async (destination: string, message: ActorMessage) => {
      relaySent.push({ destination, message });
      return realRelaySend(destination, message);
    };

    await Promise.all([localSystem.start(), relaySystem.start(), remoteSystem.start()]);
    const remoteActor = await remoteSystem.spawn(createCheckoutBehavior(), {
      id: 'mesh-route-loop',
    });

    await relaySystem.join(['node-b']);

    const deliverRemote = (
      localSystem as unknown as {
        deliverMessageRemote(
          location: string,
          address: ActorAddress,
          message: ActorMessage
        ): Promise<void>;
      }
    ).deliverMessageRemote.bind(localSystem);
    await deliverRemote('node-b', remoteActor.address, {
      type: 'SUBMIT',
      orderId: 'order-route-loop',
    } as ActorMessage);
    const relayInboundFrame = localSent.find(
      (frame) =>
        frame.destination === 'node-relay' && frame.message.type === '__runtime.remote.send'
    );
    expect(relayInboundFrame).toMatchObject({
      destination: 'node-relay',
      message: {
        type: '__runtime.remote.send',
        address: remoteActor.address,
        routeToken: {
          visitedNodes: ['node-a', 'node-b'],
          hopLimit: 2,
        },
      },
    });
    const relayDeliver = (
      relayTransport as unknown as {
        deliver(event: { source: string; message: ActorMessage }): void;
      }
    ).deliver.bind(relayTransport);
    relayDeliver({
      source: 'node-a',
      message: relayInboundFrame?.message as ActorMessage,
    });
    await Promise.all([relaySystem.flush(), remoteSystem.flush()]);

    const deadLetters = (
      relaySystem as unknown as {
        deadLetterQueue: { getAll(): ReadonlyArray<DeadLetter> };
      }
    ).deadLetterQueue;
    await waitFor(
      () => deadLetters.getAll().length === 1,
      'Expected relay dead-letter queue to record route-loop failure'
    );
    expect(relaySent).not.toContainEqual(
      expect.objectContaining({
        destination: 'node-b',
        message: expect.objectContaining({ type: '__runtime.remote.send' }),
      })
    );
    expect(deadLetters.getAll()).toEqual([
      expect.objectContaining({
        message: expect.objectContaining({ type: 'SUBMIT', orderId: 'order-route-loop' }),
        reason: 'Remote delivery failed',
      }),
    ]);
  });

  it('does not broadcast a directory unregister for node-private (local) addresses', async () => {
    const network = createInMemoryMessageTransportNetwork();
    const localTransport = network.createTransport('node-a');
    network.createTransport('node-b');
    localSystem = new ActorSystemImpl({
      nodeAddress: 'node-a',
      transport: localTransport,
    });

    // Capture every outbound transport frame so we can assert exactly which
    // directory unregisters cross the wire.
    const sent: Array<{ destination: string; message: ActorMessage }> = [];
    const realSend = localTransport.send.bind(localTransport);
    localTransport.send = async (destination: string, message: ActorMessage) => {
      sent.push({ destination, message });
      return realSend(destination, message);
    };

    await localSystem.start();
    await localTransport.connect('node-b');

    const broadcastUnregister = (
      localSystem as unknown as {
        broadcastDirectoryUnregister(address: ActorAddress): Promise<void>;
      }
    ).broadcastDirectoryUnregister.bind(localSystem);

    // A `local`-node address (e.g. the guardian) is non-unique across nodes;
    // unregistering it on a peer would delete that peer's OWN local entry.
    await broadcastUnregister('actor://local/system/guardian' as ActorAddress);
    expect(
      sent.filter((frame) => frame.message.type === '__runtime.directory.unregister')
    ).toHaveLength(0);

    // A concretely-addressed remote actor must still be unregistered so peers
    // drop the stale routing entry — the guard discriminates, not suppresses.
    await broadcastUnregister('actor://node-a/remote-checkout' as ActorAddress);
    const unregisterFrames = sent.filter(
      (frame) => frame.message.type === '__runtime.directory.unregister'
    );
    expect(unregisterFrames).toHaveLength(1);
    expect(unregisterFrames[0].destination).toBe('node-b');
    expect((unregisterFrames[0].message as unknown as { address: string }).address).toBe(
      'actor://node-a/remote-checkout'
    );
  });
});
