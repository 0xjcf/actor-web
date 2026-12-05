import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { emit, setup } from 'xstate';
import type { ActorRef } from '../actor-ref.js';
import * as agentExecutionContract from '../agent-execution-contract.js';
import * as browserEntry from '../browser.js';
import { createActorRef } from '../create-actor-ref.js';
import * as rootEntry from '../index.js';
import * as ownerEntry from '../node.js';
import {
  createProjectionTransportStatus,
  type ProjectionTransportStatus,
} from '../projection-transport.js';
import {
  type ActorEventProjection,
  type ActorRuntimeSnapshot,
  type ActorSnapshotProjection,
  type ActorTransitionRecord,
  createRuntimeGatewayCommandSource,
  createRuntimeGatewayHub,
  createRuntimeGatewayReadModelSource,
  createRuntimeGatewaySource,
  createRuntimeGatewayTraceSource,
  type RuntimeGatewayClientFrame,
  type RuntimeGatewayConnectionAdapter,
  type RuntimeGatewayInvalidFrameEvent,
  type RuntimeGatewayObserverEvent,
  type RuntimeGatewayReplayFrame,
  type RuntimeGatewayReplayStorageErrorEvent,
  type RuntimeGatewayReplayStorageProvider,
  type RuntimeGatewayScopeDescriptor,
  RuntimeGatewayScopeError,
  type RuntimeGatewayServerFrame,
  type RuntimeGatewaySource,
} from '../runtime-gateway.js';
import { createRuntimeGatewayTraceSource as createStandaloneRuntimeGatewayTraceSource } from '../runtime-gateway-trace-source.js';
import type { Message } from '../types.js';
import { Address } from '../utils/factories.js';

type CheckoutCommand = { type: 'SUBMIT'; orderId: string } | { type: 'RESET' };
type CheckoutEvent = { type: 'CHECKOUT_SUBMITTED'; orderId: string } | { type: 'CHECKOUT_RESET' };

interface CheckoutContext {
  submittedOrders: string[];
  lastSubmittedOrderId: string | null;
}

const fixedNow = () => new Date('2026-04-23T15:00:00.000Z');

async function flushGatewayFrames(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
  await Promise.resolve();
}

async function flushGatewayMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function createDeferred<TValue = void>(): {
  promise: Promise<TValue>;
  resolve(value: TValue | PromiseLike<TValue>): void;
  reject(reason?: unknown): void;
} {
  let resolve!: (value: TValue | PromiseLike<TValue>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<TValue>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, resolve, reject };
}

const checkoutMachine = setup({
  types: {
    context: {} as CheckoutContext,
    events: {} as CheckoutCommand,
    emitted: {} as CheckoutEvent,
  },
  actions: {
    emitSubmitted: emit(({ event }) => ({
      type: 'CHECKOUT_SUBMITTED' as const,
      orderId: event.type === 'SUBMIT' ? event.orderId : '',
    })),
    emitReset: emit(() => ({
      type: 'CHECKOUT_RESET' as const,
    })),
  },
}).createMachine({
  id: 'gateway-checkout',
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
          actions: ['emitSubmitted'],
        },
      },
    },
    submitted: {
      on: {
        SUBMIT: {
          target: 'submitted',
          actions: ['emitSubmitted'],
        },
        RESET: {
          target: 'ready',
          actions: ['emitReset'],
        },
      },
    },
  },
});

interface FakeConnection<TAuthContext = unknown>
  extends RuntimeGatewayConnectionAdapter<TAuthContext> {
  frames: unknown[];
  closed: boolean;
  sendAttempts: number;
  push(frame: RuntimeGatewayClientFrame): void;
  pushInvalidFrame(event: RuntimeGatewayInvalidFrameEvent): void;
  close(): void;
}

interface FakeConnectionOptions {
  sendBehavior?: (frame: unknown, attempt: number) => void | Promise<void>;
  closeBehavior?: () => void | Promise<void>;
}

function createFakeConnection<TAuthContext = unknown>(
  authContext: TAuthContext,
  options: FakeConnectionOptions = {}
): FakeConnection<TAuthContext> {
  const receiveListeners = new Set<(frame: RuntimeGatewayClientFrame) => void>();
  const invalidFrameListeners = new Set<(event: RuntimeGatewayInvalidFrameEvent) => void>();
  const closeListeners = new Set<() => void>();
  const frames: unknown[] = [];
  let sendAttempts = 0;

  return {
    authContext,
    frames,
    closed: false,
    sendAttempts: 0,
    receive(listener, onInvalidFrame) {
      receiveListeners.add(listener);
      if (onInvalidFrame) {
        invalidFrameListeners.add(onInvalidFrame);
      }
      return () => {
        receiveListeners.delete(listener);
        if (onInvalidFrame) {
          invalidFrameListeners.delete(onInvalidFrame);
        }
      };
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    send(frame) {
      sendAttempts += 1;
      this.sendAttempts = sendAttempts;
      if (options.sendBehavior) {
        return options.sendBehavior(frame, sendAttempts);
      }
      frames.push(frame);
    },
    push(frame) {
      for (const listener of Array.from(receiveListeners)) {
        listener(frame);
      }
    },
    pushInvalidFrame(event) {
      for (const listener of Array.from(invalidFrameListeners)) {
        listener(event);
      }
    },
    close() {
      this.closed = true;
      void Promise.resolve(options.closeBehavior?.()).catch(() => {});
      for (const listener of Array.from(closeListeners)) {
        listener();
      }
    },
  };
}

function createGatewaySnapshot(
  phase: string,
  context: Record<string, unknown>,
  actorKey = phase
): ActorSnapshotProjection {
  return {
    address: Address.from({ id: `actor-${actorKey}` }),
    snapshot: {
      actorId: `actor-${phase}`,
      stateLabel: phase,
      status: 'running',
      createdAt: '2026-04-23T15:00:00.000Z',
      updatedAt: '2026-04-23T15:00:00.000Z',
      correlationId: `corr-${phase}`,
      lastEventType: null,
    },
    value: phase,
    context,
  };
}

function createGatewayAddress(actorKey: string) {
  return Address.from({ id: `actor-${actorKey}` });
}

function createGatewayEvent(
  source: RuntimeGatewaySource,
  type: string,
  occurredAt = '2026-04-23T15:00:01.000Z'
): ActorEventProjection {
  return {
    address: source.address,
    envelope: {
      id: `${type}-id`,
      kind: 'fact',
      type,
      schemaVersion: 1,
      occurredAt,
      sourceActor: source.address,
      payload: {},
    },
  };
}

function replayStorageKey(replaySessionId: string, streamId: string): string {
  return `${replaySessionId}::${streamId}`;
}

function toCanonicalAuthOwnerValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    const normalized = value.trim();
    return normalized.length > 0 ? normalized : null;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  if (Array.isArray(value)) {
    const normalizedEntries = value.flatMap((entry) => {
      const normalizedValue = toCanonicalAuthOwnerValue(entry);
      return normalizedValue === null ? [] : [normalizedValue];
    });
    return normalizedEntries.length > 0 ? normalizedEntries : null;
  }

  if (typeof value === 'object') {
    const normalizedEntries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([key, entryValue]) => {
        const normalizedValue = toCanonicalAuthOwnerValue(entryValue);
        return normalizedValue === null ? [] : ([[key, normalizedValue]] as const);
      });

    return normalizedEntries.length > 0 ? Object.fromEntries(normalizedEntries) : null;
  }

  return null;
}

function replayOwnerKey(authContext: unknown): string | null {
  const canonicalValue = toCanonicalAuthOwnerValue(authContext);
  if (canonicalValue === null) {
    return null;
  }

  return `auth:${createHash('sha256').update(JSON.stringify(canonicalValue)).digest('base64url')}`;
}

function replaySessionIdForAuth(authContext: unknown, connectionIdOrResumeToken: string): string {
  const ownerKey = replayOwnerKey(authContext);
  return ownerKey ? `${ownerKey}::${connectionIdOrResumeToken}` : connectionIdOrResumeToken;
}

function toCanonicalScopeValue(value: unknown): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((entry) => toCanonicalScopeValue(entry));
  }

  if (typeof value === 'object') {
    const normalizedEntries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entryValue]) => [key, toCanonicalScopeValue(entryValue)] as const);

    return Object.fromEntries(normalizedEntries);
  }

  return String(value);
}

function replayStorageStreamId(streamId: string, scope: RuntimeGatewayScopeDescriptor): string {
  return `${streamId}::${JSON.stringify(
    toCanonicalScopeValue({
      kind: scope.kind,
      params: scope.params ?? {},
    })
  )}`;
}

function scopedReplayStorageKey(
  replaySessionId: string,
  streamId: string,
  scope: RuntimeGatewayScopeDescriptor
): string {
  return replayStorageKey(replaySessionId, replayStorageStreamId(streamId, scope));
}

function createMapBackedReplayStorageFixture(): {
  provider: RuntimeGatewayReplayStorageProvider;
  storage: Map<string, RuntimeGatewayReplayFrame[]>;
  calls: Array<{ type: 'load' | 'store'; key: string; sequences: number[] }>;
  failLoadFor(key: string): void;
  failStoreFor(key: string): void;
} {
  const storage = new Map<string, RuntimeGatewayReplayFrame[]>();
  const calls: Array<{ type: 'load' | 'store'; key: string; sequences: number[] }> = [];
  const failingLoads = new Set<string>();
  const failingStores = new Set<string>();

  return {
    provider: {
      loadFrames(replaySessionId, streamId) {
        const key = replayStorageKey(replaySessionId, streamId);
        if (failingLoads.has(key)) {
          throw new Error(`load failed for ${key}`);
        }

        const frames = storage.get(key) ?? [];
        calls.push({
          type: 'load',
          key,
          sequences: frames.map((frame) => frame.sequence),
        });
        return frames.map((frame) => ({ ...frame }));
      },
      storeFrames(replaySessionId, streamId, frames) {
        const key = replayStorageKey(replaySessionId, streamId);
        calls.push({
          type: 'store',
          key,
          sequences: frames.map((frame) => frame.sequence),
        });
        if (failingStores.has(key)) {
          throw new Error(`store failed for ${key}`);
        }

        storage.set(
          key,
          frames.map((frame) => ({ ...frame }))
        );
      },
    },
    storage,
    calls,
    failLoadFor(key) {
      failingLoads.add(key);
    },
    failStoreFor(key) {
      failingStores.add(key);
    },
  };
}

function createAsyncMapBackedReplayStorageFixture(): {
  provider: RuntimeGatewayReplayStorageProvider;
  storage: Map<string, RuntimeGatewayReplayFrame[]>;
  startedStores: Array<{ key: string; sequences: number[] }>;
  resolveNextStore(key: string): void;
} {
  const storage = new Map<string, RuntimeGatewayReplayFrame[]>();
  const startedStores: Array<{ key: string; sequences: number[] }> = [];
  const pendingStores = new Map<string, Array<() => void>>();

  return {
    provider: {
      loadFrames(replaySessionId, streamId) {
        const key = replayStorageKey(replaySessionId, streamId);
        return (storage.get(key) ?? []).map((frame) => ({ ...frame }));
      },
      storeFrames(replaySessionId, streamId, frames) {
        const key = replayStorageKey(replaySessionId, streamId);
        startedStores.push({
          key,
          sequences: frames.map((frame) => frame.sequence),
        });

        return new Promise<void>((resolve) => {
          const queue = pendingStores.get(key) ?? [];
          queue.push(() => {
            storage.set(
              key,
              frames.map((frame) => ({ ...frame }))
            );
            resolve();
          });
          pendingStores.set(key, queue);
        });
      },
    },
    storage,
    startedStores,
    resolveNextStore(key) {
      const queue = pendingStores.get(key) ?? [];
      const next = queue.shift();
      if (!next) {
        throw new Error(`No pending store for ${key}`);
      }

      if (queue.length === 0) {
        pendingStores.delete(key);
      } else {
        pendingStores.set(key, queue);
      }
      next();
    },
  };
}

function createFakeSource(
  initialPhase = 'ready',
  actorKey = initialPhase
): RuntimeGatewaySource & {
  emitSnapshot(snapshot: ActorSnapshotProjection): void;
  emitEvent(projection: ActorEventProjection): void;
  emitTransition(transition: {
    fromState: string;
    toState: string;
    fromStatus: string;
    toStatus: string;
  }): void;
  setStatus(status: ProjectionTransportStatus): void;
  sentMessages: unknown[];
  askMessages: unknown[];
  listenerCounts(): { snapshots: number; events: number; statuses: number; transitions: number };
} {
  const address = createGatewayAddress(actorKey);
  let currentSnapshot = createGatewaySnapshot(initialPhase, { phase: initialPhase }, actorKey);
  let currentStatus = createProjectionTransportStatus('connected');
  const sentMessages: unknown[] = [];
  const askMessages: unknown[] = [];
  const snapshotListeners = new Set<(projection: ActorSnapshotProjection) => void>();
  const eventListeners = new Set<(projection: ActorEventProjection) => void>();
  const statusListeners = new Set<(status: ProjectionTransportStatus) => void>();
  const transitionListeners = new Set<
    (transition: {
      fromState: string;
      toState: string;
      fromStatus: string;
      toStatus: string;
    }) => void
  >();

  return {
    address,
    snapshot() {
      return currentSnapshot;
    },
    subscribeSnapshot(listener) {
      snapshotListeners.add(listener);
      listener(currentSnapshot);
      return () => {
        snapshotListeners.delete(listener);
      };
    },
    subscribeEvent(listener) {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    transportStatus() {
      return currentStatus;
    },
    subscribeTransportStatus(listener) {
      statusListeners.add(listener);
      listener(currentStatus);
      return () => {
        statusListeners.delete(listener);
      };
    },
    subscribeTransition(listener) {
      transitionListeners.add(listener);
      return () => {
        transitionListeners.delete(listener);
      };
    },
    emitSnapshot(snapshot) {
      currentSnapshot = {
        ...snapshot,
        address,
      };
      for (const listener of Array.from(snapshotListeners)) {
        listener(currentSnapshot);
      }
    },
    emitEvent(projection) {
      for (const listener of Array.from(eventListeners)) {
        listener(projection);
      }
    },
    emitTransition(transition) {
      for (const listener of Array.from(transitionListeners)) {
        listener(transition);
      }
    },
    setStatus(status) {
      currentStatus = status;
      for (const listener of Array.from(statusListeners)) {
        listener(status);
      }
    },
    sentMessages,
    askMessages,
    async send(message) {
      sentMessages.push(message);
    },
    async ask<TResponse = unknown>(message: Message): Promise<TResponse> {
      askMessages.push(message);
      return { ok: true, messageType: message.type } as TResponse;
    },
    listenerCounts() {
      return {
        snapshots: snapshotListeners.size,
        events: eventListeners.size,
        statuses: statusListeners.size,
        transitions: transitionListeners.size,
      };
    },
  };
}

function createThrowingUnsubscribeSource() {
  const base = createFakeSource('ready', 'throwing-unsubscribe');
  const state = {
    snapshots: 0,
    events: 0,
    statuses: 0,
    transitions: 0,
  };

  return {
    ...base,
    subscribeSnapshot(listener: (projection: ActorSnapshotProjection) => void) {
      state.snapshots += 1;
      listener(base.snapshot());
      return () => {
        state.snapshots -= 1;
        throw new Error('snapshot unsubscribe failed');
      };
    },
    subscribeEvent(listener: (projection: ActorEventProjection) => void) {
      state.events += 1;
      return () => {
        state.events -= 1;
        listener(createGatewayEvent(base, 'IGNORED_EVENT'));
      };
    },
    subscribeTransportStatus(listener: (status: ProjectionTransportStatus) => void) {
      state.statuses += 1;
      listener(base.transportStatus());
      return () => {
        state.statuses -= 1;
        listener(createProjectionTransportStatus('disconnected'));
      };
    },
    subscribeTransition(listener: (transition: ActorTransitionRecord) => void) {
      state.transitions += 1;
      return () => {
        state.transitions -= 1;
        listener({
          fromState: 'ready',
          toState: 'closed',
          fromStatus: 'running',
          toStatus: 'stopped',
        });
      };
    },
    listenerCounts() {
      return { ...state };
    },
  };
}

function createThrowingSubscribeSource() {
  const base = createFakeSource('ready', 'throwing-subscribe');
  const state = {
    snapshots: 0,
    events: 0,
    statuses: 0,
    transitions: 0,
  };

  return {
    ...base,
    subscribeSnapshot(listener: (projection: ActorSnapshotProjection) => void) {
      state.snapshots += 1;
      listener(base.snapshot());
      return () => {
        state.snapshots -= 1;
      };
    },
    subscribeEvent(listener: (projection: ActorEventProjection) => void) {
      void listener;
      throw new Error('event subscribe failed');
    },
    subscribeTransportStatus(listener: (status: ProjectionTransportStatus) => void) {
      state.statuses += 1;
      listener(base.transportStatus());
      return () => {
        state.statuses -= 1;
      };
    },
    subscribeTransition(listener: (transition: ActorTransitionRecord) => void) {
      state.transitions += 1;
      return () => {
        state.transitions -= 1;
        listener({
          fromState: 'ready',
          toState: 'closed',
          fromStatus: 'running',
          toStatus: 'stopped',
        });
      };
    },
    listenerCounts() {
      return { ...state };
    },
  };
}

describe('runtime gateway source', () => {
  it('maps actor refs to snapshot, event, transport, and transition projections', async () => {
    const actor = createActorRef<CheckoutContext, CheckoutCommand>(checkoutMachine, {
      id: 'gateway-checkout',
    }) as ReturnType<typeof createActorRef<CheckoutContext, CheckoutCommand>> & { start(): void };
    actor.start();

    const source = createRuntimeGatewaySource(actor, {
      now: fixedNow,
    });

    const snapshots: ActorSnapshotProjection[] = [];
    const events: ActorEventProjection[] = [];
    const transitions: Array<{ fromState: string; toState: string }> = [];
    const statuses: string[] = [];

    const unsubscribeSnapshot = source.subscribeSnapshot((projection) => {
      snapshots.push(projection);
    });
    const unsubscribeEvent = source.subscribeEvent((projection) => {
      events.push(projection);
    });
    const unsubscribeTransition = source.subscribeTransition?.((transition) => {
      transitions.push({
        fromState: transition.fromState,
        toState: transition.toState,
      });
    });
    const unsubscribeStatus = source.subscribeTransportStatus((status) => {
      statuses.push(status.state);
    });

    await actor.send({ type: 'SUBMIT', orderId: 'order-3003' });

    unsubscribeSnapshot();
    unsubscribeEvent();
    unsubscribeTransition?.();
    unsubscribeStatus();
    await actor.stop();

    const snapshot: ActorRuntimeSnapshot = source.snapshot().snapshot;

    expect(snapshot).toMatchObject({
      stateLabel: 'submitted',
      status: 'stopped',
    });
    expect(source.transportStatus().state).toBe('local');
    expect(statuses).toEqual(['local']);
    expect(snapshots.map((projection) => projection.snapshot.stateLabel)).toEqual([
      'ready',
      'submitted',
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]?.envelope).toMatchObject({
      kind: 'fact',
      type: 'CHECKOUT_SUBMITTED',
      sourceActor: 'actor://local/gateway-checkout',
    });
    expect(transitions).toEqual([{ fromState: 'ready', toState: 'submitted' }]);
  });

  it('separates read-model gateway sources from explicit command sources', async () => {
    const actor = createActorRef<CheckoutContext, CheckoutCommand>(checkoutMachine, {
      id: 'gateway-read-model',
    }) as ReturnType<typeof createActorRef<CheckoutContext, CheckoutCommand>> & { start(): void };
    actor.start();

    const readModel = createRuntimeGatewayReadModelSource(actor, { now: fixedNow });
    const commandSource = createRuntimeGatewayCommandSource(actor, { now: fixedNow });

    expect('send' in readModel).toBe(false);
    expect('ask' in readModel).toBe(false);

    await commandSource.send?.({ type: 'SUBMIT', orderId: 'order-explicit-command' });
    await actor.stop();

    expect(readModel.snapshot().snapshot.stateLabel).toBe('submitted');
  });

  it('supports snapshot-only actor refs without emitted-event subscriptions', () => {
    const snapshot = {
      context: {
        submittedOrders: [],
        lastSubmittedOrderId: null,
      },
      value: 'ready',
      status: 'running' as const,
      matches: (state: string) => state === 'ready',
      can: () => true,
      hasTag: () => false,
      toJSON: () => ({ value: 'ready', status: 'running' }),
    };
    const actor = {
      address: createGatewayAddress('snapshot-only'),
      getSnapshot: () => snapshot,
      subscribeSnapshot(listener: (nextSnapshot: typeof snapshot) => void) {
        listener(snapshot);
        return () => {};
      },
      async send() {},
      async ask<TResponse = unknown>(): Promise<TResponse> {
        return { ok: true } as TResponse;
      },
      async stop() {},
      async isAlive() {
        return true;
      },
      async getStats() {
        return {} as never;
      },
    } as unknown as ActorRef<CheckoutContext, CheckoutCommand>;

    const source = createRuntimeGatewayReadModelSource(actor, { now: fixedNow });
    const events: ActorEventProjection[] = [];
    const unsubscribeEvent = source.subscribeEvent((event) => {
      events.push(event);
    });

    unsubscribeEvent();

    expect(source.snapshot().snapshot.stateLabel).toBe('ready');
    expect(events).toEqual([]);
  });
});

describe('runtime gateway hub', () => {
  it('accepts authenticated gateway hello frames and passes auth context to scope resolution', async () => {
    const source = createFakeSource('ready');
    const seenAuthContexts: unknown[] = [];
    const hub = createRuntimeGatewayHub({
      auth: {
        verifyToken: ({ token }) =>
          token === 'gateway-secret'
            ? { ok: true, authContext: { authorityId: 'auth-from-token' } }
            : { ok: false, reason: 'Gateway authentication rejected.' },
      },
      resolveScope: async (_scope, authContext) => {
        seenAuthContexts.push(authContext);
        return source;
      },
    });
    const connection = createFakeConnection({ authorityId: 'connection-default' });

    const detach = hub.attach(connection);
    connection.push({
      type: 'hello',
      auth: { scheme: 'token', token: 'gateway-secret' },
    });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view' },
    });
    await flushGatewayFrames();

    expect(connection.closed).toBe(false);
    expect(connection.frames[0]).toMatchObject({ type: 'ready' });
    expect(seenAuthContexts).toEqual([{ authorityId: 'auth-from-token' }]);

    detach();
  });

  it('rejects unauthenticated gateway clients before stream attachment', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      auth: {
        verifyToken: ({ token }) => token === 'gateway-secret',
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({
      type: 'hello',
      auth: { scheme: 'token', token: 'wrong-gateway-secret' },
    });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view' },
    });
    await flushGatewayFrames();

    expect(connection.closed).toBe(true);
    expect(source.listenerCounts()).toEqual({
      snapshots: 0,
      events: 0,
      statuses: 0,
      transitions: 0,
    });
    expect(connection.frames).toContainEqual({
      type: 'error',
      code: 'unauthorized',
      message: 'Authentication rejected.',
      recoverable: false,
    });
    expect(JSON.stringify(connection.frames)).not.toContain('wrong-gateway-secret');

    detach();
  });

  it('rejects frames before hello', async () => {
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => createFakeSource(),
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view', params: { authorityId: 'auth-1' } },
    });

    await flushGatewayFrames();

    expect(connection.frames).toContainEqual({
      type: 'error',
      code: 'invalid_frame',
      message: 'Send hello before subscribing to runtime streams.',
      recoverable: true,
    });

    detach();
  });

  it('evicts idle connections server-side and refreshes liveness on ping activity', async () => {
    vi.useFakeTimers();
    try {
      const source = createFakeSource('ready');
      const hub = createRuntimeGatewayHub({
        heartbeatMs: 50,
        resolveScope: async () => source,
      });
      const connection = createFakeConnection({ authorityId: 'auth-1' });

      const detach = hub.attach(connection);
      connection.push({ type: 'hello' });
      connection.push({
        type: 'subscribe',
        streamId: 'fleet-main',
        scope: { kind: 'fleet-view' },
      });
      await flushGatewayMicrotasks();

      await vi.advanceTimersByTimeAsync(40);
      connection.push({ type: 'ping', sentAt: '2026-04-23T15:00:01.000Z' });
      await flushGatewayMicrotasks();

      await vi.advanceTimersByTimeAsync(40);
      expect(connection.closed).toBe(false);
      expect(source.listenerCounts()).toEqual({
        snapshots: 1,
        events: 1,
        statuses: 1,
        transitions: 1,
      });

      await vi.advanceTimersByTimeAsync(11);
      expect(connection.closed).toBe(true);
      expect(source.listenerCounts()).toEqual({
        snapshots: 0,
        events: 0,
        statuses: 0,
        transitions: 0,
      });

      detach();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the armed idle timer when the adapter reports an external close', async () => {
    vi.useFakeTimers();
    try {
      const source = createFakeSource('ready');
      const closeBehavior = vi.fn();
      const hub = createRuntimeGatewayHub({
        heartbeatMs: 50,
        resolveScope: async () => source,
      });
      const connection = createFakeConnection(
        { authorityId: 'auth-1' },
        {
          closeBehavior,
        }
      );

      const detach = hub.attach(connection);
      connection.push({ type: 'hello' });
      connection.push({
        type: 'subscribe',
        streamId: 'fleet-main',
        scope: { kind: 'fleet-view' },
      });
      await flushGatewayMicrotasks();

      expect(vi.getTimerCount()).toBe(1);
      connection.close();

      expect(closeBehavior).toHaveBeenCalledTimes(1);
      expect(source.listenerCounts()).toEqual({
        snapshots: 0,
        events: 0,
        statuses: 0,
        transitions: 0,
      });
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(51);

      expect(closeBehavior).toHaveBeenCalledTimes(1);
      expect(connection.closed).toBe(true);

      detach();
    } finally {
      vi.useRealTimers();
    }
  });

  it('converts adapter-level malformed frames into invalid_frame errors and observer events', async () => {
    const observer = vi.fn<(event: RuntimeGatewayObserverEvent) => void>();
    const hub = createRuntimeGatewayHub({
      observer,
      resolveScope: async () => createFakeSource(),
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.pushInvalidFrame({
      reason: 'Gateway frame must be valid JSON.',
      detail: 'Unexpected token } in JSON at position 1',
    });

    await flushGatewayFrames();

    expect(connection.closed).toBe(true);
    expect(connection.frames).toContainEqual({
      type: 'error',
      code: 'invalid_frame',
      message: 'Gateway frame must be valid JSON.',
      recoverable: false,
    });
    expect(observer).toHaveBeenCalledWith({
      type: 'invalid_frame',
      connectionId: expect.any(String),
      timestamp: expect.any(String),
      message: 'Gateway frame must be valid JSON.',
      detail: 'Unexpected token } in JSON at position 1',
    });

    detach();
  });

  it('terminates the connection after consecutive outbound send failures from sync throws and rejected promises', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => source,
    });
    const connection = createFakeConnection(
      { authorityId: 'auth-1' },
      {
        sendBehavior(_frame, attempt) {
          if (attempt === 1 || attempt === 3) {
            throw new Error(`sync send failure ${attempt}`);
          }

          if (attempt === 2) {
            return Promise.reject(new Error('async send failure'));
          }
        },
      }
    );

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view' },
    });
    await flushGatewayFrames();

    expect(connection.sendAttempts).toBe(3);
    expect(connection.closed).toBe(true);
    expect(source.listenerCounts()).toEqual({
      snapshots: 0,
      events: 0,
      statuses: 0,
      transitions: 0,
    });

    detach();
  });

  it('treats timed-out outbound sends as ordered failures and terminates after the existing threshold', async () => {
    vi.useFakeTimers();

    try {
      const source = createFakeSource('ready');
      const hangingSend = createDeferred<void>();
      const hub = createRuntimeGatewayHub({
        resolveScope: async () => source,
      });
      const connection = createFakeConnection(
        { authorityId: 'auth-1' },
        {
          sendBehavior(_frame, attempt) {
            if (attempt === 2) {
              return hangingSend.promise;
            }

            if (attempt === 3 || attempt === 4) {
              return Promise.reject(new Error(`async send failure ${attempt}`));
            }
          },
        }
      );

      const detach = hub.attach(connection);
      connection.push({ type: 'hello' });
      connection.push({
        type: 'subscribe',
        streamId: 'fleet-main',
        scope: { kind: 'fleet-view' },
      });
      await flushGatewayMicrotasks();
      source.emitEvent(createGatewayEvent(source, 'gateway-event-timeout'));
      await flushGatewayMicrotasks();

      expect(connection.closed).toBe(false);
      expect(connection.sendAttempts).toBe(4);

      await vi.advanceTimersByTimeAsync(5000);
      await flushGatewayMicrotasks();

      expect(connection.closed).toBe(true);
      hangingSend.resolve();
      await flushGatewayMicrotasks();

      detach();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears pending outbound send timers during manual detach', async () => {
    vi.useFakeTimers();

    try {
      const source = createFakeSource('ready');
      const hangingSend = createDeferred<void>();
      const hub = createRuntimeGatewayHub({
        heartbeatMs: 0,
        resolveScope: async () => source,
      });
      const connection = createFakeConnection(
        { authorityId: 'auth-1' },
        {
          sendBehavior() {
            return hangingSend.promise;
          },
        }
      );

      const detach = hub.attach(connection);
      connection.push({ type: 'hello' });
      await flushGatewayMicrotasks();

      expect(connection.sendAttempts).toBe(1);
      expect(vi.getTimerCount()).toBe(1);

      detach();

      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(5000);
      hangingSend.resolve();
      await flushGatewayMicrotasks();

      expect(connection.closed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves ordered async outbound send outcomes when earlier attempts settle later', async () => {
    const source = createFakeSource('ready');
    const readySend = createDeferred<void>();
    const statusSend = createDeferred<void>();
    const snapshotSend = createDeferred<void>();
    const eventSend = createDeferred<void>();
    const attempts = new Map<number, ReturnType<typeof createDeferred<void>>>([
      [1, readySend],
      [2, statusSend],
      [3, snapshotSend],
      [4, eventSend],
    ]);
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => source,
    });
    const connection = createFakeConnection(
      { authorityId: 'auth-1' },
      {
        sendBehavior(_frame, attempt) {
          return attempts.get(attempt)?.promise;
        },
      }
    );

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view' },
    });
    await flushGatewayMicrotasks();
    source.emitEvent(createGatewayEvent(source, 'gateway-event-ordered'));
    await flushGatewayMicrotasks();

    snapshotSend.reject(new Error('snapshot failed'));
    eventSend.reject(new Error('event failed'));
    await flushGatewayMicrotasks();

    expect(connection.closed).toBe(false);

    readySend.resolve();
    await flushGatewayMicrotasks();

    expect(connection.closed).toBe(false);

    statusSend.reject(new Error('status failed'));
    await flushGatewayMicrotasks();

    expect(connection.closed).toBe(true);

    detach();
  });

  it('subscribes, fans out frames by stream, supports resync, and cleans up on close', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      resolveScope: async (scope: RuntimeGatewayScopeDescriptor) => {
        if (scope.kind !== 'fleet-view') {
          throw new RuntimeGatewayScopeError('invalid_scope', 'Unknown scope kind.');
        }

        return source;
      },
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({
      type: 'hello',
      clientVersion: 'web-1',
    });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view', params: { authorityId: 'auth-1' } },
    });

    await flushGatewayFrames();

    expect(connection.frames[0]).toMatchObject({
      type: 'ready',
      heartbeatMs: 15000,
    });
    expect(connection.frames[1]).toMatchObject({
      type: 'status',
      streamId: 'fleet-main',
      status: {
        state: 'connected',
      },
    });
    expect(connection.frames[2]).toMatchObject({
      type: 'snapshot',
      streamId: 'fleet-main',
      sequence: 1,
      projection: {
        snapshot: {
          stateLabel: 'ready',
        },
      },
    });

    source.emitEvent(createGatewayEvent(source, 'InspectionProgressRecorded'));
    source.emitTransition({
      fromState: 'ready',
      toState: 'submitted',
      fromStatus: 'running',
      toStatus: 'running',
    });

    const statusFrameCountBeforeResync = connection.frames.length;
    connection.push({
      type: 'resync',
      streamId: 'fleet-main',
      fromSequence: 2,
    });

    await flushGatewayFrames();

    expect(connection.frames[3]).toMatchObject({
      type: 'event',
      streamId: 'fleet-main',
      sequence: 2,
    });
    expect(connection.frames[4]).toMatchObject({
      type: 'transition',
      streamId: 'fleet-main',
      sequence: 3,
      transition: {
        fromState: 'ready',
        toState: 'submitted',
      },
    });
    expect(connection.frames.slice(statusFrameCountBeforeResync)).toMatchObject([
      {
        type: 'status',
        streamId: 'fleet-main',
        status: {
          state: 'replaying',
        },
      },
      {
        type: 'event',
        streamId: 'fleet-main',
        sequence: 2,
      },
      {
        type: 'transition',
        streamId: 'fleet-main',
        sequence: 3,
        transition: {
          fromState: 'ready',
          toState: 'submitted',
        },
      },
      {
        type: 'status',
        streamId: 'fleet-main',
        status: {
          state: 'connected',
        },
      },
    ]);

    expect(source.listenerCounts()).toEqual({
      snapshots: 1,
      events: 1,
      statuses: 1,
      transitions: 1,
    });

    connection.close();
    expect(source.listenerCounts()).toEqual({
      snapshots: 0,
      events: 0,
      statuses: 0,
      transitions: 0,
    });

    source.emitSnapshot(createGatewaySnapshot('submitted', { phase: 'submitted' }, 'ready'));
    expect(connection.frames).toHaveLength(9);

    detach();
  });

  it('removes stream state before cleanup and guards each unsubscribe independently', async () => {
    const source = createThrowingUnsubscribeSource();
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view' },
    });
    await flushGatewayFrames();

    expect(source.listenerCounts()).toEqual({
      snapshots: 1,
      events: 1,
      statuses: 1,
      transitions: 1,
    });

    const framesBeforeUnsubscribe = [...connection.frames];
    connection.push({
      type: 'unsubscribe',
      streamId: 'fleet-main',
    });
    await flushGatewayFrames();

    expect(source.listenerCounts()).toEqual({
      snapshots: 0,
      events: 0,
      statuses: 0,
      transitions: 0,
    });
    expect(connection.closed).toBe(false);
    expect(connection.frames).toEqual(framesBeforeUnsubscribe);

    detach();
  });

  it('does not attach stream listeners when unsubscribe arrives before scope resolution', async () => {
    const source = createFakeSource('ready');
    const pendingSource = createDeferred<RuntimeGatewaySource>();
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => pendingSource.promise,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view' },
    });
    await flushGatewayMicrotasks();

    connection.push({
      type: 'unsubscribe',
      streamId: 'fleet-main',
    });
    pendingSource.resolve(source);
    await flushGatewayFrames();

    expect(source.listenerCounts()).toEqual({
      snapshots: 0,
      events: 0,
      statuses: 0,
      transitions: 0,
    });
    expect(connection.frames).toEqual([
      expect.objectContaining({
        type: 'ready',
      }),
    ]);

    detach();
  });

  it('does not attach stream listeners when unsubscribe arrives before replay hydration resolves', async () => {
    const source = createFakeSource('ready');
    const pendingReplay = createDeferred<RuntimeGatewayReplayFrame[]>();
    const replayStorage = {
      loadFrames: vi.fn<RuntimeGatewayReplayStorageProvider['loadFrames']>(
        () => pendingReplay.promise
      ),
      storeFrames: vi.fn<RuntimeGatewayReplayStorageProvider['storeFrames']>(() => {}),
    } satisfies RuntimeGatewayReplayStorageProvider;
    const hub = createRuntimeGatewayHub({
      replayStorage,
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view' },
    });
    await flushGatewayMicrotasks();

    connection.push({
      type: 'unsubscribe',
      streamId: 'fleet-main',
    });
    pendingReplay.resolve([]);
    await flushGatewayFrames();

    expect(replayStorage.loadFrames).toHaveBeenCalledOnce();
    expect(source.listenerCounts()).toEqual({
      snapshots: 0,
      events: 0,
      statuses: 0,
      transitions: 0,
    });
    expect(connection.frames).toEqual([
      expect.objectContaining({
        type: 'ready',
      }),
    ]);

    detach();
  });

  it('unwinds partially attached listeners when subscribe registration throws', async () => {
    const source = createThrowingSubscribeSource();
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view' },
    });
    await flushGatewayFrames();

    expect(source.listenerCounts()).toEqual({
      snapshots: 0,
      events: 0,
      statuses: 0,
      transitions: 0,
    });
    expect(connection.frames).toEqual([
      expect.objectContaining({
        type: 'ready',
      }),
      expect.objectContaining({
        type: 'status',
        streamId: 'fleet-main',
      }),
      expect.objectContaining({
        type: 'snapshot',
        streamId: 'fleet-main',
      }),
      expect.objectContaining({
        type: 'error',
        streamId: 'fleet-main',
        code: 'internal_error',
        message: 'event subscribe failed',
        recoverable: false,
      }),
    ]);

    connection.push({
      type: 'unsubscribe',
      streamId: 'fleet-main',
    });
    await flushGatewayFrames();

    expect(source.listenerCounts()).toEqual({
      snapshots: 0,
      events: 0,
      statuses: 0,
      transitions: 0,
    });
    expect(connection.frames).toHaveLength(4);

    detach();
  });

  it('supports command-only subscriptions without projection listeners or replay frames', async () => {
    const source = createFakeSource('ready', 'command-only');
    const replayStorage = {
      loadFrames: vi.fn<RuntimeGatewayReplayStorageProvider['loadFrames']>(() => []),
      storeFrames: vi.fn<RuntimeGatewayReplayStorageProvider['storeFrames']>(() => {}),
    } satisfies RuntimeGatewayReplayStorageProvider;
    const hub = createRuntimeGatewayHub({
      replayStorage,
      resolveScope: async (scope: RuntimeGatewayScopeDescriptor) => {
        if (scope.kind !== 'fleet-view') {
          throw new RuntimeGatewayScopeError('invalid_scope', 'Unknown scope kind.');
        }

        return source;
      },
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello', clientVersion: 'web-1' });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-command',
      scope: { kind: 'fleet-view', params: { authorityId: 'auth-1' } },
      mode: 'command-only',
    });
    await flushGatewayFrames();

    expect(source.listenerCounts()).toEqual({
      snapshots: 0,
      events: 0,
      statuses: 1,
      transitions: 0,
    });
    expect(replayStorage.loadFrames).not.toHaveBeenCalled();
    expect(
      connection.frames.filter(
        (frame): frame is Extract<RuntimeGatewayServerFrame, { type: 'snapshot' }> =>
          typeof frame === 'object' &&
          frame !== null &&
          (frame as { type?: string }).type === 'snapshot'
      )
    ).toEqual([]);

    connection.push({
      type: 'send',
      streamId: 'fleet-command',
      message: { type: 'SUBMIT', orderId: 'order-command-only' },
    });
    connection.push({
      type: 'ask',
      streamId: 'fleet-command',
      requestId: 'request-command-only',
      message: { type: 'GET_STATUS' },
    });
    connection.push({
      type: 'resync',
      streamId: 'fleet-command',
      fromSequence: 1,
    });
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([{ type: 'SUBMIT', orderId: 'order-command-only' }]);
    expect(source.askMessages).toEqual([{ type: 'GET_STATUS' }]);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'ack',
        streamId: 'fleet-command',
      })
    );
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'reply',
        streamId: 'fleet-command',
        requestId: 'request-command-only',
        value: { ok: true, messageType: 'GET_STATUS' },
      })
    );
    expect(
      connection.frames.filter(
        (frame): frame is Extract<RuntimeGatewayServerFrame, { type: 'snapshot' }> =>
          typeof frame === 'object' &&
          frame !== null &&
          (frame as { type?: string }).type === 'snapshot'
      )
    ).toEqual([]);

    detach();
  });

  it('supports trace-only subscriptions with bounded replay and resync fallback', async () => {
    const baseSource = createFakeSource('ready', 'trace-source');
    const source = createRuntimeGatewayTraceSource(baseSource, {
      bufferSize: 2,
      now: () => new Date('2026-04-25T18:00:00.000Z'),
    });
    const replayStorage = createMapBackedReplayStorageFixture();
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'trace-main',
      scope: { kind: 'trace-source', params: { stream: 'trace' } },
      mode: 'trace-only',
    });
    await flushGatewayFrames();

    source.appendTrace({
      schemaVersion: 1,
      traceId: 'trace:1',
      actorId: 'actor://local/actor-trace-source',
      sessionId: 'session:1',
      commandId: 'cmd:1',
      receipts: [],
      status: 'pending',
    });
    source.appendTrace({
      schemaVersion: 1,
      traceId: 'trace:2',
      actorId: 'actor://local/actor-trace-source',
      sessionId: 'session:2',
      commandId: 'cmd:2',
      receipts: [],
      status: 'pending',
    });
    source.appendTrace({
      schemaVersion: 1,
      traceId: 'trace:3',
      actorId: 'actor://local/actor-trace-source',
      sessionId: 'session:3',
      commandId: 'cmd:3',
      receipts: [],
      status: 'pending',
    });
    await flushGatewayFrames();

    const firstTraceFrames = connection.frames.filter(
      (frame): frame is Extract<RuntimeGatewayServerFrame, { type: 'trace' }> =>
        frame.type === 'trace'
    );
    expect(firstTraceFrames.at(-1)?.projection).toMatchObject({
      fact: {
        code: 'trace_buffer_overflow',
      },
    });
    const firstConnectionId = connection.frames.find(
      (frame): frame is Extract<RuntimeGatewayServerFrame, { type: 'ready' }> =>
        typeof frame === 'object' && frame !== null && (frame as { type?: string }).type === 'ready'
    )?.connectionId;
    expect(firstConnectionId).toEqual(expect.any(String));

    const framesBeforeResync = connection.frames.length;
    connection.push({
      type: 'resync',
      streamId: 'trace-main',
      fromSequence: 2,
    });
    await flushGatewayFrames();

    const replayedFrames = connection.frames
      .slice(framesBeforeResync)
      .filter(
        (frame): frame is Extract<RuntimeGatewayServerFrame, { type: 'trace' }> =>
          frame.type === 'trace'
      );
    expect(replayedFrames.some((frame) => frame.sequence === 2)).toBe(true);
    expect(replayedFrames.some((frame) => frame.sequence === 3)).toBe(true);

    const latestOnlyConnection = createFakeConnection({ authorityId: 'auth-1' });
    const latestOnlyDetach = hub.attach(latestOnlyConnection);
    latestOnlyConnection.push({ type: 'hello', lastConnectionId: firstConnectionId });
    latestOnlyConnection.push({
      type: 'subscribe',
      streamId: 'trace-main',
      scope: { kind: 'trace-source', params: { stream: 'trace' } },
      mode: 'trace-only',
      fromSequence: 2,
    });
    await flushGatewayFrames();

    const resumedTraceFrames = latestOnlyConnection.frames.filter(
      (frame): frame is Extract<RuntimeGatewayServerFrame, { type: 'trace' }> =>
        frame.type === 'trace'
    );
    expect(resumedTraceFrames.some((frame) => frame.sequence === 2)).toBe(true);
    expect(resumedTraceFrames.some((frame) => frame.sequence === 3)).toBe(true);

    latestOnlyConnection.push({
      type: 'resync',
      streamId: 'trace-main',
      fromSequence: 99,
    });
    await flushGatewayFrames();

    const fallbackTrace = latestOnlyConnection.frames.findLast(
      (frame): frame is Extract<RuntimeGatewayServerFrame, { type: 'trace' }> =>
        frame.type === 'trace'
    );
    expect(fallbackTrace?.projection).toMatchObject({
      cursor: expect.any(String),
    });

    latestOnlyDetach();
    detach();
  });

  it('preserves the latest trace when bounded overflow emits an overflow fact', () => {
    const baseSource = createFakeSource('ready', 'trace-source');
    const source = createRuntimeGatewayTraceSource(baseSource, {
      bufferSize: 1,
      now: () => new Date('2026-04-25T18:00:00.000Z'),
    });

    source.appendTrace({
      schemaVersion: 1,
      traceId: 'trace:1',
      actorId: 'actor://local/actor-trace-source',
      sessionId: 'session:1',
      commandId: 'cmd:1',
      receipts: [],
      status: 'pending',
    });
    source.appendTrace({
      schemaVersion: 1,
      traceId: 'trace:2',
      actorId: 'actor://local/actor-trace-source',
      sessionId: 'session:2',
      commandId: 'cmd:2',
      receipts: [],
      status: 'pending',
    });

    expect(source.latestTrace()).toMatchObject({
      trace: expect.objectContaining({
        traceId: 'trace:2',
      }),
      fact: null,
    });
  });

  it('returns appended traces while overflow facts count only retained-window evictions', () => {
    const baseSource = createFakeSource('ready', 'trace-source');
    const source = createRuntimeGatewayTraceSource(baseSource, {
      bufferSize: 2,
      now: () => new Date('2026-04-25T18:00:00.000Z'),
    });
    const seen: Array<{ traceId?: string; factCode?: string; droppedCount?: number }> = [];

    source.subscribeTrace((projection) => {
      seen.push({
        traceId: projection.trace?.traceId,
        factCode: projection.fact?.code,
        droppedCount: projection.fact?.droppedCount,
      });
    });

    source.appendTrace({
      schemaVersion: 1,
      traceId: 'trace:1',
      actorId: 'actor://local/actor-trace-source',
      sessionId: 'session:1',
      commandId: 'cmd:1',
      receipts: [],
      status: 'pending',
    });
    source.appendTrace({
      schemaVersion: 1,
      traceId: 'trace:2',
      actorId: 'actor://local/actor-trace-source',
      sessionId: 'session:2',
      commandId: 'cmd:2',
      receipts: [],
      status: 'pending',
    });
    source.appendTrace({
      schemaVersion: 1,
      traceId: 'trace:3',
      actorId: 'actor://local/actor-trace-source',
      sessionId: 'session:3',
      commandId: 'cmd:3',
      receipts: [],
      status: 'pending',
    });
    const latestReturned = source.appendTrace({
      schemaVersion: 1,
      traceId: 'trace:4',
      actorId: 'actor://local/actor-trace-source',
      sessionId: 'session:4',
      commandId: 'cmd:4',
      receipts: [],
      status: 'pending',
    });

    expect(latestReturned).toMatchObject({
      trace: expect.objectContaining({
        traceId: 'trace:4',
      }),
      fact: null,
    });
    expect(seen.at(-1)).toMatchObject({
      factCode: 'trace_buffer_overflow',
      droppedCount: 1,
    });
  });

  it('isolates trace observers and uses one cursor contract across runtime entrypoints', () => {
    const baseSource = createFakeSource('ready', 'trace-observer');
    const rootSource = createRuntimeGatewayTraceSource(baseSource);
    const standaloneSource = createStandaloneRuntimeGatewayTraceSource({
      address: baseSource.address,
    });
    const observed: string[] = [];

    rootSource.subscribeTrace(() => {
      throw new Error('observer failure must remain advisory');
    });
    rootSource.subscribeTrace((projection) => {
      observed.push(projection.cursor);
    });

    const rootProjection = rootSource.appendTraceFact({
      code: 'trace_malformed',
      message: 'root trace',
    });
    const standaloneProjection = standaloneSource.appendTraceFact({
      code: 'trace_malformed',
      message: 'standalone trace',
    });

    expect(observed).toEqual([rootProjection.cursor]);
    expect(standaloneProjection.cursor).toBe(rootProjection.cursor);
  });

  it('bounds non-positive trace buffers and redacts extension payloads without losing join keys', () => {
    const source = createStandaloneRuntimeGatewayTraceSource(
      { address: 'actor://local/trace-sanitizer' },
      { bufferSize: 0 }
    );
    const observedFacts: string[] = [];
    source.subscribeTrace((projection) => {
      if (projection.fact) {
        observedFacts.push(projection.fact.code);
      }
    });

    const authorizationReceipt = {
      ...agentExecutionContract.createExecutionAuthorizedReceipt({
        receiptId: 'receipt:sanitized:1',
        recordId: 'record:sanitized:1',
        traceId: 'trace:sanitized:1',
        actorId: 'actor://local/trace-sanitizer',
        sessionId: 'session:sanitized:1',
        commandId: 'command:sanitized:1',
        principalId: 'principal:sanitized:1',
        sequence: 1,
        occurredAt: '2026-04-25T18:00:00.000Z',
        principal: {
          id: 'principal:sanitized:1',
          apiToken: 'principal-secret',
        },
        authorization: {
          policy: 'trace-policy-v1',
          decision: 'approved',
          credential: 'authorization-secret',
        },
      }),
      unknownSecretExtension: 'must-not-be-published',
    };
    const trace = agentExecutionContract.createAgentExecutionTrace({
      traceId: 'trace:sanitized:1',
      actorId: 'actor://local/trace-sanitizer',
      sessionId: 'session:sanitized:1',
      commandId: 'command:sanitized:1',
      principalId: 'principal:sanitized:1',
      receipts: [authorizationReceipt],
    });
    const projection = source.appendTrace(trace);
    source.appendTraceFact({
      code: 'trace_malformed',
      message: 'force bounded eviction',
    });

    expect(projection.trace).toMatchObject({
      traceId: 'trace:sanitized:1',
      commandId: 'command:sanitized:1',
      principalId: 'principal:sanitized:1',
      receipts: [
        {
          principal: {
            id: 'principal:sanitized:1',
            apiToken: '[redacted:secret]',
          },
          authorization: {
            policy: 'trace-policy-v1',
            decision: 'approved',
            credential: '[redacted:secret]',
          },
        },
      ],
    });
    expect(JSON.stringify(projection.trace)).not.toContain('unknownSecretExtension');
    expect(JSON.stringify(projection.trace)).not.toContain('must-not-be-published');
    expect(observedFacts).toContain('trace_buffer_overflow');
  });

  it('keeps throwing trace observers outside authoritative dispatch settlement', async () => {
    const source = createRuntimeGatewayTraceSource(createFakeSource('ready'));
    const settlements: string[] = [];
    source.subscribeTrace(() => {
      throw new Error('observer secret must not affect dispatch');
    });
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v4',
        }),
        idempotency: async () => ({
          outcome: 'available',
          settle: async (outcome) => {
            settlements.push(outcome);
          },
        }),
        onDecision: async () => {},
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });
    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();
    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-observer-isolation',
      message: { type: 'SUBMIT', orderId: 'order-observer-isolation' },
      metadata: { commandId: 'cmd-observer-isolation' },
    });
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([{ type: 'SUBMIT', orderId: 'order-observer-isolation' }]);
    expect(settlements).toEqual(['dispatch_succeeded']);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'ack',
        requestId: 'send-request-observer-isolation',
      })
    );
    detach();
  });

  it('redacts provider exception details from durable trace facts', async () => {
    const baseSource = createFakeSource('ready');
    baseSource.send = async () => {
      throw new Error('provider secret command-token-123');
    };
    baseSource.ask = async () => {
      throw new Error('provider secret ask-token-456');
    };
    const source = createRuntimeGatewayTraceSource(baseSource);
    const traceFacts: unknown[] = [];
    source.subscribeTrace((projection) => {
      if (projection.fact) {
        traceFacts.push(projection.fact);
      }
    });
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v4',
        }),
        onDecision: async () => {},
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });
    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-redacted-trace',
      message: { type: 'SUBMIT', orderId: 'order-redacted-trace' },
      metadata: { commandId: 'cmd-redacted-send' },
    });
    await flushGatewayFrames();
    expect(traceFacts.at(-1)).toEqual({
      code: 'trace_dispatch_failed',
      message: 'Runtime command dispatch failed.',
    });

    connection.push({
      type: 'ask',
      streamId: 'checkout-main',
      requestId: 'ask-request-redacted-trace',
      message: { type: 'GET_COUNT' },
      metadata: { commandId: 'cmd-redacted-ask' },
    });
    await flushGatewayFrames();
    expect(traceFacts.at(-1)).toEqual({
      code: 'trace_dispatch_failed',
      message: 'Runtime ask dispatch failed.',
    });
    expect(JSON.stringify(traceFacts)).not.toContain('ask-token-456');
    detach();
  });

  it('classifies primitive malformed traces without echoing the raw primitive', () => {
    const baseSource = createFakeSource('ready', 'trace-source');
    const source = createRuntimeGatewayTraceSource(baseSource);

    const projection = source.appendTrace('secret-token');

    expect(projection).toMatchObject({
      trace: null,
      fact: {
        code: 'trace_malformed',
        detail: 'invalid_primitive:string',
      },
    });
  });

  it('records ask results with null output when redaction returns undefined', async () => {
    const source = createRuntimeGatewayTraceSource(createFakeSource('ready'));
    const redactSpy = vi
      .spyOn(agentExecutionContract, 'redactAgentExecutionValue')
      .mockReturnValue(undefined);
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v4',
        }),
        onDecision: async () => {},
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'ready' },
    });
    await flushGatewayFrames();
    connection.push({
      type: 'ask',
      streamId: 'checkout-main',
      requestId: 'ask-request-null-redaction',
      message: { type: 'GET_COUNT' },
      timeoutMs: 1000,
      metadata: { commandId: 'cmd-ask-null-redaction' },
    });
    await flushGatewayFrames();

    const askTrace = source.latestTrace();
    expect(askTrace?.trace?.receipts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          receiptKind: 'result',
          result: expect.objectContaining({
            output: null,
          }),
        }),
      ])
    );
    expect(redactSpy).toHaveBeenCalledWith({
      ok: true,
      messageType: 'GET_COUNT',
    });

    redactSpy.mockRestore();
    detach();
  });

  it('falls back to latest snapshot when requested replay range is unavailable', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      replayBufferSize: 1,
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view' },
    });
    await flushGatewayFrames();

    source.emitEvent(createGatewayEvent(source, 'InspectionProgressRecorded'));
    source.emitTransition({
      fromState: 'ready',
      toState: 'submitted',
      fromStatus: 'running',
      toStatus: 'running',
    });

    const frameCountBeforeResync = connection.frames.length;
    connection.push({
      type: 'resync',
      streamId: 'fleet-main',
      fromSequence: 2,
    });
    await flushGatewayFrames();

    expect(connection.frames.slice(frameCountBeforeResync)).toMatchObject([
      {
        type: 'status',
        streamId: 'fleet-main',
        status: { state: 'replaying' },
      },
      {
        type: 'snapshot',
        streamId: 'fleet-main',
        sequence: 4,
        projection: createGatewaySnapshot('ready', { phase: 'ready' }),
      },
      {
        type: 'status',
        streamId: 'fleet-main',
        status: { state: 'connected' },
      },
    ]);

    detach();
  });

  it('hydrates stored replay before source listeners attach and seeds live sequence from restored frames', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const attachmentOrder: string[] = [];
    const replaySessionId = 'resume-connection';
    const streamId = 'fleet-main';
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const storageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, replaySessionId),
      streamId,
      scope
    );
    const baseSource = createFakeSource('submitted', 'fleet-main');
    const source: RuntimeGatewaySource = {
      ...baseSource,
      subscribeSnapshot(listener) {
        attachmentOrder.push('subscribeSnapshot');
        return baseSource.subscribeSnapshot(listener);
      },
    };
    replayStorage.storage.set(storageKey, [
      {
        type: 'snapshot',
        streamId,
        sequence: 1,
        projection: createGatewaySnapshot('ready', { phase: 'ready' }, 'fleet-main'),
      },
      {
        type: 'event',
        streamId,
        sequence: 2,
        projection: createGatewayEvent(baseSource, 'InspectionProgressRecorded'),
      },
    ]);

    const loadFramesSpy = vi.spyOn(replayStorage.provider, 'loadFrames');
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    loadFramesSpy.mockImplementation((loadedReplaySessionId, loadedStreamId) => {
      attachmentOrder.push('loadFrames');
      return (
        replayStorage.storage.get(replayStorageKey(loadedReplaySessionId, loadedStreamId)) ?? []
      );
    });

    connection.push({
      type: 'hello',
      lastConnectionId: replaySessionId,
    });
    connection.push({
      type: 'subscribe',
      streamId,
      scope,
    });
    await flushGatewayFrames();

    expect(attachmentOrder).toEqual(['loadFrames', 'subscribeSnapshot']);
    expect(connection.frames[2]).toMatchObject({
      type: 'snapshot',
      streamId,
      sequence: 3,
      projection: {
        snapshot: {
          stateLabel: 'submitted',
        },
      },
    });

    detach();
    loadFramesSpy.mockRestore();
  });

  it('persists bounded live replay frames and restores them across hub restart with the same replay session id', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const firstSource = createFakeSource('ready', 'fleet-main');
    const firstHub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => firstSource,
    });
    const firstConnection = createFakeConnection({ authorityId: 'auth-1' });

    const firstDetach = firstHub.attach(firstConnection);
    firstConnection.push({ type: 'hello' });
    firstConnection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope,
    });
    await flushGatewayFrames();

    const firstConnectionId = (firstConnection.frames[0] as { connectionId: string }).connectionId;
    const storageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, firstConnectionId),
      'fleet-main',
      scope
    );

    firstSource.emitEvent(createGatewayEvent(firstSource, 'InspectionProgressRecorded'));
    firstSource.emitTransition({
      fromState: 'ready',
      toState: 'submitted',
      fromStatus: 'running',
      toStatus: 'running',
    });
    await flushGatewayFrames();

    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([
      1, 2, 3,
    ]);

    firstDetach();

    const secondSource = createFakeSource('submitted', 'fleet-main');
    const secondHub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => secondSource,
    });
    const secondConnection = createFakeConnection({ authorityId: 'auth-1' });

    const secondDetach = secondHub.attach(secondConnection);
    secondConnection.push({
      type: 'hello',
      lastConnectionId: firstConnectionId,
    });
    secondConnection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope,
    });
    await flushGatewayFrames();

    expect(secondConnection.frames[2]).toMatchObject({
      type: 'snapshot',
      streamId: 'fleet-main',
      sequence: 4,
      projection: {
        snapshot: {
          stateLabel: 'submitted',
        },
      },
    });

    const frameCountBeforeResync = secondConnection.frames.length;
    secondConnection.push({
      type: 'resync',
      streamId: 'fleet-main',
      fromSequence: 2,
    });
    await flushGatewayFrames();

    expect(secondConnection.frames.slice(frameCountBeforeResync)).toMatchObject([
      {
        type: 'status',
        streamId: 'fleet-main',
        status: { state: 'replaying' },
      },
      {
        type: 'event',
        streamId: 'fleet-main',
        sequence: 2,
      },
      {
        type: 'transition',
        streamId: 'fleet-main',
        sequence: 3,
      },
      {
        type: 'snapshot',
        streamId: 'fleet-main',
        sequence: 4,
      },
      {
        type: 'status',
        streamId: 'fleet-main',
        status: { state: 'connected' },
      },
    ]);
    expect(
      replayStorage.calls.some((call) => call.type === 'load' && call.key === storageKey)
    ).toBe(true);

    secondDetach();
  });

  it('prevents a different authenticated owner from reusing a prior connection replay session', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const firstSource = createFakeSource('ready', 'fleet-main');
    const secondSource = createFakeSource('submitted', 'fleet-main');
    let resolveScopeCalls = 0;
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => {
        resolveScopeCalls += 1;
        return resolveScopeCalls === 1 ? firstSource : secondSource;
      },
    });
    const firstConnection = createFakeConnection({ authorityId: 'auth-1' });

    const firstDetach = hub.attach(firstConnection);
    firstConnection.push({ type: 'hello' });
    firstConnection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope,
    });
    await flushGatewayFrames();

    const firstConnectionId = (firstConnection.frames[0] as { connectionId: string }).connectionId;
    const authOneStorageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, firstConnectionId),
      'fleet-main',
      scope
    );

    firstSource.emitEvent(createGatewayEvent(firstSource, 'InspectionProgressRecorded'));
    await flushGatewayFrames();
    expect(replayStorage.storage.get(authOneStorageKey)?.map((frame) => frame.sequence)).toEqual([
      1, 2,
    ]);

    const secondConnection = createFakeConnection({ authorityId: 'auth-2' });
    const secondDetach = hub.attach(secondConnection);
    secondConnection.push({
      type: 'hello',
      lastConnectionId: firstConnectionId,
    });
    secondConnection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope,
    });
    await flushGatewayFrames();

    expect(secondConnection.frames[2]).toMatchObject({
      type: 'snapshot',
      streamId: 'fleet-main',
      sequence: 1,
      projection: {
        snapshot: {
          stateLabel: 'submitted',
        },
      },
    });

    const frameCountBeforeResync = secondConnection.frames.length;
    secondConnection.push({
      type: 'resync',
      streamId: 'fleet-main',
      fromSequence: 1,
    });
    await flushGatewayFrames();

    expect(secondConnection.frames.slice(frameCountBeforeResync)).toMatchObject([
      {
        type: 'status',
        streamId: 'fleet-main',
        status: { state: 'replaying' },
      },
      {
        type: 'snapshot',
        streamId: 'fleet-main',
        sequence: 1,
      },
      {
        type: 'status',
        streamId: 'fleet-main',
        status: { state: 'connected' },
      },
    ]);
    expect(secondConnection.frames.slice(frameCountBeforeResync)).not.toContainEqual(
      expect.objectContaining({
        type: 'event',
        projection: expect.objectContaining({
          envelope: expect.objectContaining({
            type: 'InspectionProgressRecorded',
          }),
        }),
      })
    );

    secondDetach();
    firstDetach();
  });

  it('does not load legacy plain replay storage for authenticated owner-bound resume keys', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const replaySessionId = 'resume-connection';
    const streamId = 'fleet-main';
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const legacyStorageKey = scopedReplayStorageKey(replaySessionId, streamId, scope);
    const ownerBoundStorageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, replaySessionId),
      streamId,
      scope
    );
    const source = createFakeSource('submitted', 'fleet-main');

    replayStorage.storage.set(legacyStorageKey, [
      {
        type: 'snapshot',
        streamId,
        sequence: 1,
        projection: createGatewaySnapshot('ready', { phase: 'legacy-ready' }, 'fleet-main'),
      },
      {
        type: 'event',
        streamId,
        sequence: 2,
        projection: createGatewayEvent(source, 'LegacyReplayRecovered'),
      },
    ]);

    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({
      type: 'hello',
      lastConnectionId: replaySessionId,
    });
    connection.push({
      type: 'subscribe',
      streamId,
      scope,
    });
    await flushGatewayFrames();

    expect(connection.frames[2]).toMatchObject({
      type: 'snapshot',
      streamId,
      sequence: 1,
      projection: {
        snapshot: {
          stateLabel: 'submitted',
        },
      },
    });
    expect(connection.frames).not.toContainEqual(
      expect.objectContaining({
        type: 'event',
        projection: expect.objectContaining({
          envelope: expect.objectContaining({
            type: 'LegacyReplayRecovered',
          }),
        }),
      })
    );
    expect(
      replayStorage.calls.some((call) => call.type === 'load' && call.key === legacyStorageKey)
    ).toBe(false);
    expect(
      replayStorage.calls.some((call) => call.type === 'load' && call.key === ownerBoundStorageKey)
    ).toBe(true);

    detach();
  });

  it('falls back to a fresh replay session when no stable owner key is available', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const firstSource = createFakeSource('ready', 'fleet-main');
    const secondSource = createFakeSource('submitted', 'fleet-main');
    let resolveScopeCalls = 0;
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => {
        resolveScopeCalls += 1;
        return resolveScopeCalls === 1 ? firstSource : secondSource;
      },
    });
    const firstConnection = createFakeConnection(undefined);

    const firstDetach = hub.attach(firstConnection);
    firstConnection.push({ type: 'hello' });
    firstConnection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope,
    });
    await flushGatewayFrames();

    const firstConnectionId = (firstConnection.frames[0] as { connectionId: string }).connectionId;
    const firstStorageKey = scopedReplayStorageKey(firstConnectionId, 'fleet-main', scope);

    firstSource.emitEvent(createGatewayEvent(firstSource, 'InspectionProgressRecorded'));
    await flushGatewayFrames();
    expect(replayStorage.storage.get(firstStorageKey)?.map((frame) => frame.sequence)).toEqual([
      1, 2,
    ]);

    const secondConnection = createFakeConnection(undefined);
    const secondDetach = hub.attach(secondConnection);
    secondConnection.push({
      type: 'hello',
      lastConnectionId: firstConnectionId,
    });
    secondConnection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope,
    });
    await flushGatewayFrames();

    const secondConnectionId = (secondConnection.frames[0] as { connectionId: string })
      .connectionId;
    const secondStorageKey = scopedReplayStorageKey(secondConnectionId, 'fleet-main', scope);

    expect(secondConnection.frames[2]).toMatchObject({
      type: 'snapshot',
      streamId: 'fleet-main',
      sequence: 1,
      projection: {
        snapshot: {
          stateLabel: 'submitted',
        },
      },
    });
    expect(secondStorageKey).not.toBe(firstStorageKey);

    const frameCountBeforeResync = secondConnection.frames.length;
    secondConnection.push({
      type: 'resync',
      streamId: 'fleet-main',
      fromSequence: 1,
    });
    await flushGatewayFrames();

    expect(secondConnection.frames.slice(frameCountBeforeResync)).toMatchObject([
      {
        type: 'status',
        streamId: 'fleet-main',
        status: { state: 'replaying' },
      },
      {
        type: 'snapshot',
        streamId: 'fleet-main',
        sequence: 1,
      },
      {
        type: 'status',
        streamId: 'fleet-main',
        status: { state: 'connected' },
      },
    ]);
    expect(secondConnection.frames.slice(frameCountBeforeResync)).not.toContainEqual(
      expect.objectContaining({
        type: 'event',
        projection: expect.objectContaining({
          envelope: expect.objectContaining({
            type: 'InspectionProgressRecorded',
          }),
        }),
      })
    );

    secondDetach();
    firstDetach();
  });

  it('serializes async replay persistence so stale store completions cannot overwrite newer tails', async () => {
    const replayStorage = createAsyncMapBackedReplayStorageFixture();
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope,
    });
    await flushGatewayFrames();

    const connectionId = (connection.frames[0] as { connectionId: string }).connectionId;
    const storageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, connectionId),
      'fleet-main',
      scope
    );

    source.emitEvent(createGatewayEvent(source, 'InspectionProgressRecorded'));
    source.emitTransition({
      fromState: 'ready',
      toState: 'submitted',
      fromStatus: 'running',
      toStatus: 'running',
    });
    await flushGatewayFrames();

    expect(replayStorage.startedStores).toEqual([{ key: storageKey, sequences: [1] }]);
    expect(replayStorage.storage.has(storageKey)).toBe(false);

    replayStorage.resolveNextStore(storageKey);
    await flushGatewayFrames();
    expect(replayStorage.startedStores).toEqual([
      { key: storageKey, sequences: [1] },
      { key: storageKey, sequences: [1, 2] },
    ]);
    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([1]);

    replayStorage.resolveNextStore(storageKey);
    await flushGatewayFrames();
    expect(replayStorage.startedStores).toEqual([
      { key: storageKey, sequences: [1] },
      { key: storageKey, sequences: [1, 2] },
      { key: storageKey, sequences: [1, 2, 3] },
    ]);
    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([1, 2]);

    replayStorage.resolveNextStore(storageKey);
    await flushGatewayFrames();
    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([
      1, 2, 3,
    ]);

    detach();
  });

  it('skips queued replay persistence during synchronous detach after the active store settles', async () => {
    const replayStorage = createAsyncMapBackedReplayStorageFixture();
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope,
    });
    await flushGatewayFrames();

    const connectionId = (connection.frames[0] as { connectionId: string }).connectionId;
    const storageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, connectionId),
      'fleet-main',
      scope
    );

    source.emitEvent(createGatewayEvent(source, 'InspectionProgressRecorded'));
    source.emitTransition({
      fromState: 'ready',
      toState: 'submitted',
      fromStatus: 'running',
      toStatus: 'running',
    });
    await flushGatewayFrames();

    expect(replayStorage.startedStores).toEqual([{ key: storageKey, sequences: [1] }]);

    detach();
    replayStorage.resolveNextStore(storageKey);
    await flushGatewayFrames();

    expect(replayStorage.startedStores).toEqual([{ key: storageKey, sequences: [1] }]);
    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([1]);
    expect(() => replayStorage.resolveNextStore(storageKey)).toThrowError(
      `No pending store for ${storageKey}`
    );
  });

  it('serializes replay persistence across overlapping attachments that share a replay session and stream id', async () => {
    const replayStorage = createAsyncMapBackedReplayStorageFixture();
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const firstSource = createFakeSource('ready', 'fleet-main');
    const secondSource = createFakeSource('submitted', 'fleet-main');
    let resolveScopeCalls = 0;
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => {
        resolveScopeCalls += 1;
        return resolveScopeCalls === 1 ? firstSource : secondSource;
      },
    });
    const firstConnection = createFakeConnection({ authorityId: 'auth-1' });
    const secondConnection = createFakeConnection({ authorityId: 'auth-1' });

    const firstDetach = hub.attach(firstConnection);
    firstConnection.push({ type: 'hello' });
    firstConnection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope,
    });
    await flushGatewayFrames();

    const replaySessionId = (firstConnection.frames[0] as { connectionId: string }).connectionId;
    const storageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, replaySessionId),
      'fleet-main',
      scope
    );

    expect(replayStorage.startedStores).toEqual([{ key: storageKey, sequences: [1] }]);

    const secondDetach = hub.attach(secondConnection);
    secondConnection.push({
      type: 'hello',
      lastConnectionId: replaySessionId,
    });
    secondConnection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope,
    });
    await flushGatewayFrames();

    secondSource.emitEvent(createGatewayEvent(secondSource, 'InspectionProgressRecorded'));
    await flushGatewayFrames();

    expect(replayStorage.startedStores).toEqual([{ key: storageKey, sequences: [1] }]);
    expect(replayStorage.storage.has(storageKey)).toBe(false);

    replayStorage.resolveNextStore(storageKey);
    await flushGatewayFrames();
    expect(replayStorage.startedStores).toEqual([
      { key: storageKey, sequences: [1] },
      { key: storageKey, sequences: [1] },
    ]);
    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([1]);

    replayStorage.resolveNextStore(storageKey);
    await flushGatewayFrames();
    expect(replayStorage.startedStores).toEqual([
      { key: storageKey, sequences: [1] },
      { key: storageKey, sequences: [1] },
      { key: storageKey, sequences: [1, 2] },
    ]);
    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([1]);

    replayStorage.resolveNextStore(storageKey);
    await flushGatewayFrames();
    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([1, 2]);

    secondDetach();
    firstDetach();
  });

  it('discards restored durable replay when the reused stream id resolves to a different source', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const replaySessionId = 'resume-connection';
    const streamId = 'fleet-main';
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const storageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, replaySessionId),
      streamId,
      scope
    );
    const previousSource = createFakeSource('ready', 'old-scope');

    replayStorage.storage.set(storageKey, [
      {
        type: 'snapshot',
        streamId,
        sequence: 1,
        projection: createGatewaySnapshot('ready', { phase: 'ready' }, 'old-scope'),
      },
      {
        type: 'event',
        streamId,
        sequence: 2,
        projection: createGatewayEvent(previousSource, 'InspectionProgressRecorded'),
      },
    ]);

    const newSource = createFakeSource('submitted', 'new-scope');
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => newSource,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({
      type: 'hello',
      lastConnectionId: replaySessionId,
    });
    connection.push({
      type: 'subscribe',
      streamId,
      scope,
    });
    await flushGatewayFrames();

    expect(connection.frames[2]).toMatchObject({
      type: 'snapshot',
      streamId,
      sequence: 1,
      projection: {
        address: createGatewayAddress('new-scope'),
        snapshot: {
          stateLabel: 'submitted',
        },
      },
    });

    newSource.emitEvent(createGatewayEvent(newSource, 'InspectionProgressRecorded'));
    await flushGatewayFrames();

    const frameCountBeforeResync = connection.frames.length;
    connection.push({
      type: 'resync',
      streamId,
      fromSequence: 1,
    });
    await flushGatewayFrames();

    expect(connection.frames.slice(frameCountBeforeResync)).toMatchObject([
      {
        type: 'status',
        streamId,
        status: { state: 'replaying' },
      },
      {
        type: 'snapshot',
        streamId,
        sequence: 1,
        projection: {
          address: createGatewayAddress('new-scope'),
        },
      },
      {
        type: 'event',
        streamId,
        sequence: 2,
        projection: {
          address: createGatewayAddress('new-scope'),
        },
      },
      {
        type: 'status',
        streamId,
        status: { state: 'connected' },
      },
    ]);

    expect(connection.frames.slice(frameCountBeforeResync)).not.toContainEqual(
      expect.objectContaining({
        type: 'event',
        projection: expect.objectContaining({
          address: createGatewayAddress('old-scope'),
        }),
      })
    );
    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([1, 2]);
    expect(
      replayStorage.storage
        .get(storageKey)
        ?.map((frame) => (frame.type === 'transition' ? null : frame.projection.address))
    ).toEqual([createGatewayAddress('new-scope'), createGatewayAddress('new-scope')]);

    detach();
  });

  it('discards transition-only durable replay tails when the source identity cannot be verified', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const replaySessionId = 'resume-connection';
    const streamId = 'fleet-main';
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const storageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, replaySessionId),
      streamId,
      scope
    );

    replayStorage.storage.set(storageKey, [
      {
        type: 'transition',
        streamId,
        sequence: 9,
        transition: {
          fromState: 'ready',
          toState: 'submitted',
          fromStatus: 'running',
          toStatus: 'running',
        },
      },
    ]);

    const newSource = createFakeSource('submitted', 'new-scope');
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => newSource,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({
      type: 'hello',
      lastConnectionId: replaySessionId,
    });
    connection.push({
      type: 'subscribe',
      streamId,
      scope,
    });
    await flushGatewayFrames();

    expect(connection.frames[2]).toMatchObject({
      type: 'snapshot',
      streamId,
      sequence: 1,
      projection: {
        address: createGatewayAddress('new-scope'),
        snapshot: {
          stateLabel: 'submitted',
        },
      },
    });
    expect(connection.frames).not.toContainEqual(
      expect.objectContaining({
        type: 'transition',
        streamId,
        sequence: 10,
      })
    );

    const frameCountBeforeResync = connection.frames.length;
    connection.push({
      type: 'resync',
      streamId,
      fromSequence: 1,
    });
    await flushGatewayFrames();

    expect(connection.frames.slice(frameCountBeforeResync)).toMatchObject([
      {
        type: 'status',
        streamId,
        status: { state: 'replaying' },
      },
      {
        type: 'snapshot',
        streamId,
        sequence: 1,
        projection: {
          address: createGatewayAddress('new-scope'),
        },
      },
      {
        type: 'status',
        streamId,
        status: { state: 'connected' },
      },
    ]);
    expect(connection.frames.slice(frameCountBeforeResync)).not.toContainEqual(
      expect.objectContaining({
        type: 'transition',
      })
    );
    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([1]);
    expect(replayStorage.storage.get(storageKey)?.[0]).toMatchObject({
      type: 'snapshot',
      sequence: 1,
      projection: {
        address: createGatewayAddress('new-scope'),
      },
    });

    detach();
  });

  it('isolates durable replay storage for the same actor address when scope params change', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const replaySessionId = 'resume-connection';
    const streamId = 'fleet-main';
    const firstScope: RuntimeGatewayScopeDescriptor = {
      kind: 'fleet-view',
      params: { authorityId: 'auth-1', vehicleId: 'vehicle-1' },
    };
    const secondScope: RuntimeGatewayScopeDescriptor = {
      kind: 'fleet-view',
      params: { authorityId: 'auth-1', vehicleId: 'vehicle-2' },
    };
    const firstStorageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, replaySessionId),
      streamId,
      firstScope
    );
    const secondStorageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, replaySessionId),
      streamId,
      secondScope
    );
    const sharedActorKey = 'shared-fleet-actor';
    const firstSource = createFakeSource('ready', sharedActorKey);
    const secondSource = createFakeSource('submitted', sharedActorKey);
    let resolveScopeCalls = 0;
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      resolveScope: async () => {
        resolveScopeCalls += 1;
        return resolveScopeCalls === 1 ? firstSource : secondSource;
      },
    });
    const firstConnection = createFakeConnection({ authorityId: 'auth-1' });
    const secondConnection = createFakeConnection({ authorityId: 'auth-1' });

    const firstDetach = hub.attach(firstConnection);
    firstConnection.push({
      type: 'hello',
      lastConnectionId: replaySessionId,
    });
    firstConnection.push({
      type: 'subscribe',
      streamId,
      scope: firstScope,
    });
    await flushGatewayFrames();

    firstSource.emitEvent(createGatewayEvent(firstSource, 'VehicleOneReplayRecorded'));
    await flushGatewayFrames();

    expect(replayStorage.storage.get(firstStorageKey)?.map((frame) => frame.sequence)).toEqual([
      1, 2,
    ]);
    expect(replayStorage.storage.has(secondStorageKey)).toBe(false);

    const secondDetach = hub.attach(secondConnection);
    secondConnection.push({
      type: 'hello',
      lastConnectionId: replaySessionId,
    });
    secondConnection.push({
      type: 'subscribe',
      streamId,
      scope: secondScope,
    });
    await flushGatewayFrames();

    expect(secondConnection.frames[2]).toMatchObject({
      type: 'snapshot',
      streamId,
      sequence: 1,
      projection: {
        address: createGatewayAddress(sharedActorKey),
        snapshot: {
          stateLabel: 'submitted',
        },
      },
    });

    secondSource.emitEvent(createGatewayEvent(secondSource, 'VehicleTwoReplayRecorded'));
    await flushGatewayFrames();

    const frameCountBeforeResync = secondConnection.frames.length;
    secondConnection.push({
      type: 'resync',
      streamId,
      fromSequence: 1,
    });
    await flushGatewayFrames();

    expect(secondConnection.frames.slice(frameCountBeforeResync)).toMatchObject([
      {
        type: 'status',
        streamId,
        status: { state: 'replaying' },
      },
      {
        type: 'snapshot',
        streamId,
        sequence: 1,
        projection: {
          address: createGatewayAddress(sharedActorKey),
        },
      },
      {
        type: 'event',
        streamId,
        sequence: 2,
        projection: {
          address: createGatewayAddress(sharedActorKey),
          envelope: {
            type: 'VehicleTwoReplayRecorded',
          },
        },
      },
      {
        type: 'status',
        streamId,
        status: { state: 'connected' },
      },
    ]);
    expect(secondConnection.frames.slice(frameCountBeforeResync)).not.toContainEqual(
      expect.objectContaining({
        type: 'event',
        projection: expect.objectContaining({
          envelope: expect.objectContaining({
            type: 'VehicleOneReplayRecorded',
          }),
        }),
      })
    );
    expect(replayStorage.storage.get(firstStorageKey)?.map((frame) => frame.sequence)).toEqual([
      1, 2,
    ]);
    expect(replayStorage.storage.get(secondStorageKey)?.map((frame) => frame.sequence)).toEqual([
      1, 2,
    ]);
    expect(firstStorageKey).not.toBe(secondStorageKey);

    secondDetach();
    firstDetach();
  });

  it('reports replay storage load failures and keeps the gateway live', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const onReplayStorageError = vi.fn<(event: RuntimeGatewayReplayStorageErrorEvent) => void>();
    const replaySessionId = 'faulty-connection';
    const expectedReplaySessionId = replaySessionIdForAuth(
      { authorityId: 'auth-1' },
      replaySessionId
    );
    const streamId = 'fleet-main';
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const storageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, replaySessionId),
      streamId,
      scope
    );
    replayStorage.failLoadFor(storageKey);

    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      onReplayStorageError,
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({
      type: 'hello',
      lastConnectionId: replaySessionId,
    });
    connection.push({
      type: 'subscribe',
      streamId,
      scope,
    });
    await flushGatewayFrames();

    source.emitEvent(createGatewayEvent(source, 'InspectionProgressRecorded'));
    await flushGatewayFrames();

    expect(onReplayStorageError).toHaveBeenCalledTimes(1);
    expect(onReplayStorageError).toHaveBeenCalledWith({
      operation: 'load',
      replaySessionId: expectedReplaySessionId,
      streamId,
      error: expect.any(Error),
    });
    expect(connection.closed).toBe(false);
    expect(source.listenerCounts()).toEqual({
      snapshots: 1,
      events: 1,
      statuses: 1,
      transitions: 1,
    });
    expect(connection.frames).toContainEqual({
      type: 'snapshot',
      streamId,
      sequence: 1,
      projection: createGatewaySnapshot('ready', { phase: 'ready' }),
    });
    expect(connection.frames).toContainEqual({
      type: 'event',
      streamId,
      sequence: 2,
      projection: createGatewayEvent(source, 'InspectionProgressRecorded'),
    });
    expect(replayStorage.storage.get(storageKey)?.map((frame) => frame.sequence)).toEqual([1, 2]);

    detach();
  });

  it('reports replay storage store failures and keeps the gateway live', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const onReplayStorageError = vi.fn<(event: RuntimeGatewayReplayStorageErrorEvent) => void>();
    const replaySessionId = 'faulty-connection';
    const expectedReplaySessionId = replaySessionIdForAuth(
      { authorityId: 'auth-1' },
      replaySessionId
    );
    const streamId = 'fleet-main';
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const storageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, replaySessionId),
      streamId,
      scope
    );
    replayStorage.failStoreFor(storageKey);

    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      onReplayStorageError,
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({
      type: 'hello',
      lastConnectionId: replaySessionId,
    });
    connection.push({
      type: 'subscribe',
      streamId,
      scope,
    });
    await flushGatewayFrames();

    source.emitEvent(createGatewayEvent(source, 'InspectionProgressRecorded'));
    await flushGatewayFrames();

    expect(onReplayStorageError).toHaveBeenCalled();
    expect(onReplayStorageError).toHaveBeenNthCalledWith(1, {
      operation: 'store',
      replaySessionId: expectedReplaySessionId,
      streamId,
      error: expect.any(Error),
      frameCount: 1,
    });
    expect(connection.closed).toBe(false);
    expect(connection.frames).toContainEqual({
      type: 'snapshot',
      streamId,
      sequence: 1,
      projection: createGatewaySnapshot('ready', { phase: 'ready' }),
    });
    expect(connection.frames).toContainEqual({
      type: 'event',
      streamId,
      sequence: 2,
      projection: createGatewayEvent(source, 'InspectionProgressRecorded'),
    });
    expect(replayStorage.storage.has(storageKey)).toBe(false);

    detach();
  });

  it('fails closed when the inbound queue limit is exceeded and reports observer evidence', async () => {
    let releaseScope: (() => void) | undefined;
    const scopeReady = new Promise<void>((resolve) => {
      releaseScope = resolve;
    });
    const observer = vi.fn<(event: RuntimeGatewayObserverEvent) => void>();
    const hub = createRuntimeGatewayHub({
      inboundQueueLimit: 1,
      observer,
      resolveScope: async () => {
        await scopeReady;
        return createFakeSource();
      },
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    await flushGatewayFrames();

    connection.push({
      type: 'subscribe',
      streamId: 'fleet-main',
      scope: { kind: 'fleet-view' },
    });
    connection.push({
      type: 'ping',
      sentAt: '2026-04-23T15:00:01.000Z',
    });
    connection.push({
      type: 'ping',
      sentAt: '2026-04-23T15:00:02.000Z',
    });

    await flushGatewayFrames();

    expect(connection.closed).toBe(true);
    expect(connection.frames).toContainEqual({
      type: 'error',
      code: 'invalid_frame',
      message: 'Gateway inbound queue limit exceeded.',
      recoverable: false,
    });
    expect(observer).toHaveBeenCalledWith({
      type: 'inbound_queue_overflow',
      connectionId: expect.any(String),
      timestamp: expect.any(String),
      message: 'Gateway inbound queue limit exceeded.',
      queueDepth: 1,
      queueLimit: 1,
    });

    releaseScope?.();
    await flushGatewayFrames();

    detach();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 0, -1])(
    'normalizes invalid inbound queue limit %p to the safe default',
    async (invalidLimit) => {
      let releaseScope: (() => void) | undefined;
      const scopeReady = new Promise<void>((resolve) => {
        releaseScope = resolve;
      });
      const observer = vi.fn<(event: RuntimeGatewayObserverEvent) => void>();
      const hub = createRuntimeGatewayHub({
        inboundQueueLimit: invalidLimit,
        observer,
        resolveScope: async () => {
          await scopeReady;
          return createFakeSource();
        },
      });
      const connection = createFakeConnection({ authorityId: 'auth-1' });

      const detach = hub.attach(connection);
      connection.push({ type: 'hello' });
      await flushGatewayFrames();

      connection.push({
        type: 'subscribe',
        streamId: 'fleet-main',
        scope: { kind: 'fleet-view' },
      });
      for (let index = 0; index <= 64; index += 1) {
        connection.push({
          type: 'ping',
          sentAt: `2026-04-23T15:00:${String(index).padStart(2, '0')}.000Z`,
        });
      }

      await flushGatewayFrames();

      expect(connection.closed).toBe(true);
      expect(connection.frames).toContainEqual({
        type: 'error',
        code: 'invalid_frame',
        message: 'Gateway inbound queue limit exceeded.',
        recoverable: false,
      });
      expect(observer).toHaveBeenCalledWith({
        type: 'inbound_queue_overflow',
        connectionId: expect.any(String),
        timestamp: expect.any(String),
        message: 'Gateway inbound queue limit exceeded.',
        queueDepth: 64,
        queueLimit: 64,
      });

      releaseScope?.();
      await flushGatewayFrames();
      detach();
    }
  );

  it('swallows replay storage error hook failures and keeps the gateway live', async () => {
    const replayStorage = createMapBackedReplayStorageFixture();
    const replaySessionId = 'faulty-connection';
    const streamId = 'fleet-main';
    const scope: RuntimeGatewayScopeDescriptor = { kind: 'fleet-view' };
    const storageKey = scopedReplayStorageKey(
      replaySessionIdForAuth({ authorityId: 'auth-1' }, replaySessionId),
      streamId,
      scope
    );
    replayStorage.failStoreFor(storageKey);

    const source = createFakeSource('ready');
    const onReplayStorageError = vi.fn(() => {
      throw new Error('observer failed');
    });
    const hub = createRuntimeGatewayHub({
      replayStorage: replayStorage.provider,
      onReplayStorageError,
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({
      type: 'hello',
      lastConnectionId: replaySessionId,
    });
    connection.push({
      type: 'subscribe',
      streamId,
      scope,
    });
    await flushGatewayFrames();

    source.emitEvent(createGatewayEvent(source, 'InspectionProgressRecorded'));
    await flushGatewayFrames();

    expect(onReplayStorageError).toHaveBeenCalled();
    expect(connection.closed).toBe(false);
    expect(connection.frames).toContainEqual({
      type: 'event',
      streamId,
      sequence: 2,
      projection: createGatewayEvent(source, 'InspectionProgressRecorded'),
    });
    expect(replayStorage.storage.has(storageKey)).toBe(false);

    detach();
  });

  it('routes send and ask commands through subscribed runtime sources', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-1',
      message: { type: 'SUBMIT', orderId: 'order-gateway' },
    });
    connection.push({
      type: 'ask',
      streamId: 'checkout-main',
      requestId: 'request-1',
      message: { type: 'GET_COUNT' },
      timeoutMs: 1000,
    });
    await flushGatewayFrames();
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([{ type: 'SUBMIT', orderId: 'order-gateway' }]);
    expect(source.askMessages).toEqual([{ type: 'GET_COUNT' }]);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'ack',
        streamId: 'checkout-main',
        requestId: 'send-request-1',
      })
    );
    expect(
      connection.frames.find((frame) => (frame as { type?: string }).type === 'reply')
    ).toMatchObject({
      type: 'reply',
      streamId: 'checkout-main',
      requestId: 'request-1',
      value: { ok: true, messageType: 'GET_COUNT' },
    });
    const legacyAck = connection.frames.find(
      (frame) =>
        (frame as { type?: string; requestId?: string }).type === 'ack' &&
        (frame as { requestId?: string }).requestId === 'send-request-1'
    ) as { authorization?: unknown } | undefined;
    const legacyReply = connection.frames.find(
      (frame) =>
        (frame as { type?: string; requestId?: string }).type === 'reply' &&
        (frame as { requestId?: string }).requestId === 'request-1'
    ) as { authorization?: unknown } | undefined;
    expect(legacyAck?.authorization).toBeUndefined();
    expect(legacyReply?.authorization).toBeUndefined();

    detach();
  });

  it('reduces authenticated gateway context to a credential-free principal and emits authorization facts before dispatch', async () => {
    const source = createFakeSource('ready');
    const seenDecisions: unknown[] = [];
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: (authContext) => ({
          id: `principal:${(authContext as { authorityId: string }).authorityId}`,
          kind: 'authenticated',
          role: 'operator',
        }),
        policy: async ({ metadata }) => ({
          outcome: 'authorized',
          policy: metadata?.capability ?? 'runtime-default-allow',
        }),
        onDecision: (decision) => {
          seenDecisions.push(decision);
        },
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1', token: 'drop-me' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-credential-free',
      message: { type: 'SUBMIT', orderId: 'order-gateway' },
      metadata: {
        commandId: 'cmd-gateway-send-1',
        correlationId: 'corr-gateway-send-1',
        capability: 'checkout.submit',
        revision: 7,
      },
    });
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([{ type: 'SUBMIT', orderId: 'order-gateway' }]);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'ack',
        streamId: 'checkout-main',
        requestId: 'send-request-credential-free',
        authorization: expect.objectContaining({
          principal: expect.objectContaining({
            id: 'principal:auth-1',
            kind: 'authenticated',
            role: 'operator',
          }),
          authorization: expect.objectContaining({
            policy: 'checkout.submit',
            decision: 'approved',
          }),
        }),
      })
    );
    expect(seenDecisions).toContainEqual(
      expect.objectContaining({
        admissionReceipt: expect.objectContaining({
          actorId: 'actor://local/actor-ready',
        }),
        principal: expect.objectContaining({
          id: 'principal:auth-1',
          kind: 'authenticated',
        }),
        authorizationReceipt: expect.objectContaining({
          authorization: expect.objectContaining({
            policy: 'checkout.submit',
            decision: 'approved',
          }),
        }),
      })
    );
    expect(JSON.stringify(seenDecisions)).not.toContain('drop-me');

    detach();
  });

  it('fails closed when opted-in gateway admission omits the explicit principal resolver or durable decision sink', async () => {
    const source = createFakeSource('ready');
    const missingResolverHub = createRuntimeGatewayHub({
      commandAdmission: {
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v3',
        }),
        onDecision: async () => {},
      } as unknown as Parameters<typeof createRuntimeGatewayHub>[0]['commandAdmission'],
      resolveScope: async () => source,
    });
    const missingResolverConnection = createFakeConnection({ authorityId: 'auth-1' });

    const detachMissingResolver = missingResolverHub.attach(missingResolverConnection);
    missingResolverConnection.push({ type: 'hello' });
    missingResolverConnection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();
    missingResolverConnection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-missing-resolver',
      message: { type: 'SUBMIT', orderId: 'order-missing-resolver' },
      metadata: { commandId: 'cmd-missing-resolver' },
    });
    await flushGatewayFrames();

    expect(missingResolverConnection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-missing-resolver',
        rejection: expect.objectContaining({
          admissionStage: 'schema-admitted',
          reason: expect.objectContaining({
            code: 'missing_principal',
            detail: 'commandAdmission requires an explicit principal resolver.',
          }),
        }),
      })
    );
    expect(source.sentMessages).toEqual([]);
    detachMissingResolver();

    const missingSinkHub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v3',
        }),
      } as unknown as Parameters<typeof createRuntimeGatewayHub>[0]['commandAdmission'],
      resolveScope: async () => source,
    });
    const missingSinkConnection = createFakeConnection({ authorityId: 'auth-1' });

    const detachMissingSink = missingSinkHub.attach(missingSinkConnection);
    missingSinkConnection.push({ type: 'hello' });
    missingSinkConnection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();
    missingSinkConnection.push({
      type: 'ask',
      streamId: 'checkout-main',
      requestId: 'ask-request-missing-sink',
      message: { type: 'GET_COUNT' },
      metadata: { commandId: 'cmd-missing-sink' },
    });
    await flushGatewayFrames();

    expect(missingSinkConnection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'ask-request-missing-sink',
        rejection: expect.objectContaining({
          admissionStage: 'schema-admitted',
          reason: expect.objectContaining({
            code: 'missing_decision_sink',
            detail: 'commandAdmission requires an explicit durable decision sink.',
          }),
        }),
      })
    );
    expect(source.askMessages).toEqual([]);
    detachMissingSink();
  });

  it('fails closed when resolvePrincipal throws and sanitizes the failure detail', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => {
          throw new Error('resolver-secret-token-007');
        },
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v3',
        }),
        onDecision: async () => {},
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();
    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-principal-resolution-failure',
      message: { type: 'SUBMIT', orderId: 'order-principal-resolution-failure' },
      metadata: { commandId: 'cmd-principal-resolution-failure' },
    });
    await flushGatewayFrames();

    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-principal-resolution-failure',
        code: 'unauthorized',
        rejection: expect.objectContaining({
          admissionStage: 'schema-admitted',
          reason: expect.objectContaining({
            code: 'principal_resolution_failure',
            detail: 'Principal resolver threw before returning a principal.',
          }),
        }),
      })
    );
    expect(JSON.stringify(connection.frames)).not.toContain('resolver-secret-token-007');
    expect(source.sentMessages).toEqual([]);
    detach();
  });

  it('awaits async resolvePrincipal before authorizing gateway dispatch', async () => {
    const source = createFakeSource('ready');
    const decisions: AgentExecutionAdmissionDecision[] = [];
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: async (authContext) => ({
          id: `principal:${(authContext as { authorityId: string }).authorityId}`,
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v3',
        }),
        onDecision: async (decision) => {
          decisions.push(decision);
        },
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-async-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();
    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-async-principal',
      message: { type: 'SUBMIT', orderId: 'order-async-principal' },
      metadata: { commandId: 'cmd-async-principal' },
    });
    await flushGatewayFrames();

    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'ack',
        requestId: 'send-request-async-principal',
      })
    );
    expect(source.sentMessages).toContainEqual({
      type: 'SUBMIT',
      orderId: 'order-async-principal',
    });
    expect(decisions).toContainEqual(
      expect.objectContaining({
        principal: expect.objectContaining({
          id: 'principal:auth-async-1',
          kind: 'authenticated',
        }),
      })
    );
    detach();
  });

  it('fails closed when async resolvePrincipal rejects and sanitizes the failure detail', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: async () => {
          throw new Error('resolver-secret-token-async-008');
        },
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v3',
        }),
        onDecision: async () => {},
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();
    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-principal-resolution-async-failure',
      message: { type: 'SUBMIT', orderId: 'order-principal-resolution-async-failure' },
      metadata: { commandId: 'cmd-principal-resolution-async-failure' },
    });
    await flushGatewayFrames();

    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-principal-resolution-async-failure',
        code: 'unauthorized',
        rejection: expect.objectContaining({
          admissionStage: 'schema-admitted',
          reason: expect.objectContaining({
            code: 'principal_resolution_failure',
            detail: 'Principal resolver threw before returning a principal.',
          }),
        }),
      })
    );
    expect(JSON.stringify(connection.frames)).not.toContain('resolver-secret-token-async-008');
    expect(source.sentMessages).toEqual([]);
    detach();
  });

  it('generates distinct fallback command ids for same-tick gateway admission rejections without client command ids', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date('2026-07-29T03:30:00.000Z'));
      const source = createFakeSource('ready');
      const hub = createRuntimeGatewayHub({
        commandAdmission: {
          policy: async () => ({
            outcome: 'authorized',
            policy: 'checkout-policy-v3',
          }),
          onDecision: async () => {},
        } as unknown as Parameters<typeof createRuntimeGatewayHub>[0]['commandAdmission'],
        resolveScope: async () => source,
      });
      const connection = createFakeConnection({ authorityId: 'auth-1' });

      const detach = hub.attach(connection);
      connection.push({ type: 'hello' });
      connection.push({
        type: 'subscribe',
        streamId: 'checkout-main',
        scope: { kind: 'checkout' },
      });
      await flushGatewayMicrotasks();
      connection.push({
        type: 'send',
        streamId: 'checkout-main',
        requestId: 'send-request-missing-resolver-1',
        message: { type: 'SUBMIT', orderId: 'order-missing-resolver-1' },
      });
      connection.push({
        type: 'send',
        streamId: 'checkout-main',
        requestId: 'send-request-missing-resolver-2',
        message: { type: 'SUBMIT', orderId: 'order-missing-resolver-2' },
      });
      await flushGatewayMicrotasks();

      const rejectionCommandIds = connection.frames
        .filter(
          (frame): frame is Extract<RuntimeGatewayServerFrame, { type: 'error' }> =>
            typeof frame === 'object' &&
            frame !== null &&
            'type' in frame &&
            frame.type === 'error' &&
            frame.requestId !== undefined &&
            frame.requestId.startsWith('send-request-missing-resolver-')
        )
        .map((frame) => frame.rejection?.commandId);

      expect(rejectionCommandIds).toHaveLength(2);
      expect(rejectionCommandIds[0]).toBeDefined();
      expect(rejectionCommandIds[1]).toBeDefined();
      expect(rejectionCommandIds[0]).not.toBe(rejectionCommandIds[1]);
      detach();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects credential-bearing gateway principals before dispatch and never leaks them into decisions or frames', async () => {
    const source = createFakeSource('ready');
    const seenDecisions: unknown[] = [];
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:auth-1',
          kind: 'authenticated',
          Authorization: 'Bearer bearer-value-001',
          claims: {
            ApiKey: 'api-key-value-001',
          },
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout.submit',
        }),
        onDecision: (decision) => {
          seenDecisions.push(decision);
        },
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-secret-principal',
      message: { type: 'SUBMIT', orderId: 'order-gateway-secret' },
      metadata: {
        commandId: 'cmd-gateway-secret-principal',
        capability: 'checkout.submit',
      },
    });
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([]);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-secret-principal',
        rejection: expect.objectContaining({
          reason: expect.objectContaining({
            code: 'credential_bearing_principal',
          }),
        }),
      })
    );
    expect(JSON.stringify(connection.frames)).not.toContain('bearer-value-001');
    expect(JSON.stringify(connection.frames)).not.toContain('api-key-value-001');
    expect(JSON.stringify(seenDecisions)).not.toContain('bearer-value-001');
    expect(JSON.stringify(seenDecisions)).not.toContain('api-key-value-001');

    detach();
  });

  it('fails closed when command admission denies or the policy adapter fails', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: (authContext) => ({
          id: `principal:${(authContext as { authorityId: string }).authorityId}`,
          kind: 'authenticated',
        }),
        policy: async ({ metadata }) => {
          if (metadata?.commandId === 'cmd-policy-failure') {
            throw new Error('policy offline');
          }
          return {
            outcome: 'rejected',
            policy: 'checkout-policy-v1',
            code: 'authorization_denied',
            detail: 'approval missing',
          };
        },
        onDecision: async () => {},
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-denied',
      message: { type: 'SUBMIT', orderId: 'order-denied' },
      metadata: {
        commandId: 'cmd-denied',
        capability: 'checkout.submit',
      },
    });
    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-policy-failure',
      message: { type: 'SUBMIT', orderId: 'order-failed-closed' },
      metadata: {
        commandId: 'cmd-policy-failure',
        capability: 'checkout.submit',
      },
    });
    await flushGatewayFrames();
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([]);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        streamId: 'checkout-main',
        requestId: 'send-request-denied',
        code: 'forbidden',
        rejection: expect.objectContaining({
          admissionStage: 'execution-authorized',
          reason: expect.objectContaining({
            code: 'authorization_denied',
            detail: 'approval missing',
          }),
        }),
      })
    );
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        streamId: 'checkout-main',
        requestId: 'send-request-policy-failure',
        code: 'forbidden',
        rejection: expect.objectContaining({
          admissionStage: 'execution-authorized',
          reason: expect.objectContaining({
            code: 'policy_adapter_failure',
            detail: 'Policy adapter threw before returning a decision.',
          }),
        }),
      })
    );

    detach();
  });

  it('fails closed when command admission is configured without an explicit policy adapter', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        onDecision: async () => {},
      } as unknown as Parameters<typeof createRuntimeGatewayHub>[0]['commandAdmission'],
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-missing-policy',
      message: { type: 'SUBMIT', orderId: 'order-missing-policy' },
      metadata: {
        commandId: 'cmd-missing-policy',
      },
    });
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([]);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        streamId: 'checkout-main',
        requestId: 'send-request-missing-policy',
        code: 'forbidden',
        rejection: expect.objectContaining({
          admissionStage: 'schema-admitted',
          reason: expect.objectContaining({
            code: 'missing_policy_adapter',
          }),
        }),
      })
    );

    detach();
  });

  it('rejects duplicate idempotency keys before gateway send or ask dispatch and fails closed on claim errors', async () => {
    const source = createFakeSource('ready');
    const claims: string[] = [];
    const settlements: string[] = [];
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v2',
        }),
        idempotency: async ({ metadata }) => {
          const key = metadata.idempotencyKey ?? '(missing)';
          claims.push(key);
          if (key === 'idem-duplicate') {
            return {
              outcome: 'duplicate',
              detail: 'duplicate command already observed',
            };
          }
          if (key === 'idem-claim-error') {
            throw new Error('claim store offline');
          }
          return {
            outcome: 'available',
            settle: async (outcome) => {
              settlements.push(outcome);
            },
          };
        },
        onDecision: async () => {},
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-duplicate',
      message: { type: 'SUBMIT', orderId: 'order-duplicate' },
      metadata: {
        commandId: 'cmd-duplicate-send',
        idempotencyKey: 'idem-duplicate',
      },
    });
    connection.push({
      type: 'ask',
      streamId: 'checkout-main',
      requestId: 'ask-request-duplicate',
      message: { type: 'GET_COUNT' },
      timeoutMs: 1000,
      metadata: {
        commandId: 'cmd-duplicate-ask',
        idempotencyKey: 'idem-duplicate',
      },
    });
    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-claim-error',
      message: { type: 'SUBMIT', orderId: 'order-claim-error' },
      metadata: {
        commandId: 'cmd-claim-error',
        idempotencyKey: 'idem-claim-error',
      },
    });
    await flushGatewayFrames();
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([]);
    expect(source.askMessages).toEqual([]);
    expect(claims).toEqual(['idem-duplicate', 'idem-duplicate', 'idem-claim-error']);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-duplicate',
        rejection: expect.objectContaining({
          reason: expect.objectContaining({
            code: 'duplicate_idempotency_key',
            detail: 'duplicate command already observed',
          }),
        }),
      })
    );
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'ask-request-duplicate',
        rejection: expect.objectContaining({
          reason: expect.objectContaining({
            code: 'duplicate_idempotency_key',
          }),
        }),
      })
    );
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-claim-error',
        rejection: expect.objectContaining({
          reason: expect.objectContaining({
            code: 'idempotency_adapter_failure',
            detail: 'Idempotency adapter threw before returning a claim result.',
          }),
        }),
      })
    );
    detach();
  });

  it('settles gateway idempotency claims for sink failures, send failures, and successful asks', async () => {
    const sinkSource = createFakeSource('ready');
    const sinkSettlements: string[] = [];
    const sinkHub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v4',
        }),
        idempotency: async () => ({
          outcome: 'available',
          settle: async (outcome) => {
            sinkSettlements.push(outcome);
          },
        }),
        onDecision: async () => {
          throw new Error('sink offline');
        },
      },
      resolveScope: async () => sinkSource,
    });
    const sinkConnection = createFakeConnection({ authorityId: 'auth-1' });
    const detachSink = sinkHub.attach(sinkConnection);
    sinkConnection.push({ type: 'hello' });
    sinkConnection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();
    sinkConnection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-sink-failure',
      message: { type: 'SUBMIT', orderId: 'order-sink-failure' },
      metadata: { commandId: 'cmd-sink-failure' },
    });
    await flushGatewayFrames();

    expect(sinkConnection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-sink-failure',
        rejection: expect.objectContaining({
          reason: expect.objectContaining({
            code: 'decision_sink_failure',
            detail: 'Decision sink threw before recording the admission decision.',
          }),
        }),
      })
    );
    expect(sinkSource.sentMessages).toEqual([]);
    expect(sinkSettlements).toContain('not_dispatched');
    expect(JSON.stringify(sinkConnection.frames)).not.toContain('sink offline');
    detachSink();

    const dispatchSource = createFakeSource('ready');
    const originalSend = dispatchSource.send;
    const dispatchSettlements: string[] = [];
    dispatchSource.send = async () => {
      throw new Error('dispatch exploded');
    };
    const dispatchHub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v4',
        }),
        idempotency: async () => ({
          outcome: 'available',
          settle: async (outcome) => {
            dispatchSettlements.push(outcome);
          },
        }),
        onDecision: async () => {},
      },
      resolveScope: async () => dispatchSource,
    });
    const dispatchConnection = createFakeConnection({ authorityId: 'auth-1' });
    const detachDispatch = dispatchHub.attach(dispatchConnection);
    dispatchConnection.push({ type: 'hello' });
    dispatchConnection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();
    dispatchConnection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-dispatch-failure',
      message: { type: 'SUBMIT', orderId: 'order-dispatch-failure' },
      metadata: { commandId: 'cmd-dispatch-failure' },
    });
    await flushGatewayFrames();

    expect(dispatchConnection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-dispatch-failure',
        code: 'internal_error',
        message: 'dispatch exploded',
      })
    );
    expect(dispatchSettlements).toContain('dispatch_indeterminate');
    dispatchSource.send = originalSend;
    detachDispatch();

    const askSource = createFakeSource('ready');
    const askSettlements: string[] = [];
    const askHub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v4',
        }),
        idempotency: async () => ({
          outcome: 'available',
          settle: async (outcome) => {
            askSettlements.push(outcome);
          },
        }),
        onDecision: async () => {},
      },
      resolveScope: async () => askSource,
    });
    const askConnection = createFakeConnection({ authorityId: 'auth-1' });
    const detachAsk = askHub.attach(askConnection);
    askConnection.push({ type: 'hello' });
    askConnection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();
    askConnection.push({
      type: 'ask',
      streamId: 'checkout-main',
      requestId: 'ask-request-idempotent-success',
      message: { type: 'GET_COUNT' },
      timeoutMs: 1000,
      metadata: { commandId: 'cmd-ask-idempotent-success' },
    });
    await flushGatewayFrames();

    expect(askConnection.frames).toContainEqual(
      expect.objectContaining({
        type: 'reply',
        requestId: 'ask-request-idempotent-success',
        authorization: expect.any(Object),
      })
    );
    expect(askSettlements).toContain('dispatch_succeeded');
    detachAsk();

    const postDispatchSource = createRuntimeGatewayTraceSource(createFakeSource('ready'));
    const postDispatchSettlements: string[] = [];
    const postDispatchHub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v4',
        }),
        idempotency: async () => ({
          outcome: 'available',
          settle: async (outcome) => {
            postDispatchSettlements.push(outcome);
            if (outcome === 'dispatch_succeeded') {
              throw new Error('settlement secret gateway-token-789');
            }
          },
        }),
        onDecision: async () => {},
      },
      resolveScope: async () => postDispatchSource,
    });
    const postDispatchConnection = createFakeConnection({ authorityId: 'auth-1' });
    const detachPostDispatch = postDispatchHub.attach(postDispatchConnection);
    postDispatchConnection.push({ type: 'hello' });
    postDispatchConnection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();
    postDispatchConnection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-post-dispatch-settlement-failure',
      message: { type: 'SUBMIT', orderId: 'order-post-dispatch-settlement-failure' },
      metadata: { commandId: 'cmd-post-dispatch-settlement-failure' },
    });
    await flushGatewayFrames();

    expect(postDispatchSource.sentMessages).toEqual([
      { type: 'SUBMIT', orderId: 'order-post-dispatch-settlement-failure' },
    ]);
    expect(postDispatchSettlements).toEqual(['dispatch_succeeded']);
    expect(postDispatchConnection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-post-dispatch-settlement-failure',
        code: 'internal_error',
        message: 'Dispatch outcome could not be recorded after execution.',
      })
    );
    expect(JSON.stringify(postDispatchConnection.frames)).not.toContain('gateway-token-789');
    expect(
      postDispatchConnection.frames.filter(
        (frame) =>
          typeof frame === 'object' &&
          frame !== null &&
          'type' in frame &&
          frame.type === 'ack' &&
          'requestId' in frame &&
          frame.requestId === 'send-request-post-dispatch-settlement-failure'
      )
    ).toHaveLength(0);
    const postDispatchTrace = postDispatchSource.latestTrace();
    expect(
      postDispatchTrace?.trace?.receipts.some(
        (receipt) => receipt.receiptKind === 'result' && receipt.status === 'succeeded'
      )
    ).toBe(false);
    detachPostDispatch();
  });

  it('fails closed when metadata requests idempotency without an adapter', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v2',
        }),
        onDecision: async () => {},
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-missing-idempotency-adapter',
      message: { type: 'SUBMIT', orderId: 'order-no-adapter' },
      metadata: {
        commandId: 'cmd-no-idem-adapter',
        idempotencyKey: 'idem-no-adapter',
      },
    });
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([]);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-missing-idempotency-adapter',
        rejection: expect.objectContaining({
          reason: expect.objectContaining({
            code: 'missing_idempotency_adapter',
            detail:
              'commandAdmission metadata.idempotencyKey requires an explicit idempotency adapter.',
          }),
        }),
      })
    );

    detach();
  });

  it('fails trace-only subscriptions when the resolved source does not implement trace streaming', async () => {
    const sourceWithoutTrace = createFakeSource('ready') as RuntimeGatewaySource;
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => sourceWithoutTrace,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'trace-main',
      scope: { kind: 'checkout', params: { stream: 'trace' } },
      mode: 'trace-only',
    });
    await flushGatewayFrames();

    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        streamId: 'trace-main',
        code: 'internal_error',
        message: 'Runtime scope does not expose trace streaming.',
      })
    );
    detach();
  });

  it('exports the supported helpers only from their owning entry', () => {
    expect(ownerEntry.createRuntimeGatewayTraceSource).toBeTypeOf('function');
    for (const entry of [rootEntry, browserEntry])
      expect(entry).not.toHaveProperty('createRuntimeGatewayTraceSource');
  });

  it('rejects malformed command metadata without dispatching or throwing', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      commandAdmission: {
        resolvePrincipal: () => ({
          id: 'principal:gateway-authenticated',
          kind: 'authenticated',
        }),
        policy: async () => ({
          outcome: 'authorized',
          policy: 'checkout-policy-v2',
        }),
        onDecision: async () => {},
      },
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-invalid-metadata',
      message: { type: 'SUBMIT', orderId: 'order-invalid-metadata' },
      metadata: {
        commandId: 'cmd-invalid-metadata',
        revision: -1,
      },
    });
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([]);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-invalid-metadata',
        code: 'invalid_frame',
        rejection: expect.objectContaining({
          reason: expect.objectContaining({
            code: 'invalid_command_metadata',
            detail: 'revision must be a non-negative integer.',
          }),
        }),
      })
    );

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-invalid-metadata-container',
      message: { type: 'SUBMIT', orderId: 'order-invalid-metadata-container' },
      metadata: null as never,
    });
    await flushGatewayFrames();

    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'error',
        requestId: 'send-request-invalid-metadata-container',
        code: 'invalid_frame',
        rejection: expect.objectContaining({
          reason: expect.objectContaining({
            code: 'invalid_command_metadata',
            detail: 'metadata must be a JSON object when provided.',
          }),
        }),
      })
    );

    detach();
  });

  it('echoes send request ids on command errors', async () => {
    const source = createFakeSource('ready');
    source.send = async () => {
      throw new Error('command send failed');
    };
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-2',
      message: { type: 'SUBMIT', orderId: 'order-gateway' },
    });
    await flushGatewayFrames();

    expect(connection.frames).toContainEqual({
      type: 'error',
      streamId: 'checkout-main',
      requestId: 'send-request-2',
      code: 'internal_error',
      message: 'command send failed',
      recoverable: false,
    });

    detach();
  });

  it('serializes inbound command handling while an earlier frame is still in flight', async () => {
    const firstSend = createDeferred<void>();
    const handledMessages: string[] = [];
    const source = createFakeSource('ready');
    source.send = async (message) => {
      handledMessages.push(`start:${message.type}`);
      if (message.type === 'FIRST') {
        await firstSend.promise;
      }
      handledMessages.push(`finish:${message.type}`);
    };
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'subscribe',
      streamId: 'checkout-main',
      scope: { kind: 'checkout' },
    });
    await flushGatewayFrames();

    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-1',
      message: { type: 'FIRST' },
    });
    connection.push({
      type: 'send',
      streamId: 'checkout-main',
      requestId: 'send-request-2',
      message: { type: 'SECOND' },
    });
    await flushGatewayMicrotasks();

    expect(handledMessages).toEqual(['start:FIRST']);

    firstSend.resolve();
    await flushGatewayFrames();

    expect(handledMessages).toEqual([
      'start:FIRST',
      'finish:FIRST',
      'start:SECOND',
      'finish:SECOND',
    ]);
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'ack',
        streamId: 'checkout-main',
        requestId: 'send-request-1',
      })
    );
    expect(connection.frames).toContainEqual(
      expect.objectContaining({
        type: 'ack',
        streamId: 'checkout-main',
        requestId: 'send-request-2',
      })
    );

    detach();
  });

  it('rejects command frames for invalid and unsubscribed streams', async () => {
    const source = createFakeSource('ready');
    const hub = createRuntimeGatewayHub({
      resolveScope: async () => source,
    });
    const connection = createFakeConnection({ authorityId: 'auth-1' });

    const detach = hub.attach(connection);
    connection.push({ type: 'hello' });
    connection.push({
      type: 'send',
      streamId: 'missing',
      requestId: 'missing-send-request',
      message: { type: 'SUBMIT', orderId: 'order-gateway' },
    });
    connection.push({
      type: 'ask',
      streamId: 'missing',
      requestId: 'missing-ask-request',
      message: { type: 'GET_COUNT' },
    });
    connection.push({
      type: 'ask',
      streamId: '',
      requestId: 'empty-stream-ask-request',
      message: { type: 'GET_COUNT' },
    });
    await flushGatewayFrames();

    expect(source.sentMessages).toEqual([]);
    expect(connection.frames).toContainEqual({
      type: 'error',
      streamId: 'missing',
      requestId: 'missing-send-request',
      code: 'not_found',
      message: 'Cannot send command to an unsubscribed stream.',
      recoverable: true,
    });
    expect(connection.frames).toContainEqual({
      type: 'error',
      streamId: 'missing',
      requestId: 'missing-ask-request',
      code: 'not_found',
      message: 'Cannot send command to an unsubscribed stream.',
      recoverable: true,
    });
    expect(connection.frames).toContainEqual({
      type: 'error',
      requestId: 'empty-stream-ask-request',
      code: 'invalid_frame',
      message: 'command requires a non-empty streamId.',
      recoverable: true,
    });

    detach();
  });
});
