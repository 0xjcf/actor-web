/**
 * @module actor-core/runtime/machine-actor
 * @description XState machine actor wrapper implementing ActorInstance interface
 *
 * This module provides a wrapper around XState actors to make them compatible
 * with the polymorphic ActorInstance interface, enabling mixed actor types
 * in the actor system.
 */

import type { Actor, AnyStateMachine, EventFrom, SnapshotFrom, Subscription } from 'xstate';
import { assign, createActor } from 'xstate';
import type { ActorInstance } from './actor-instance.js';
import type { ActorMessage } from './actor-system.js';
import type { ActorSnapshot, ActorStatus, Message } from './types.js';
import { asError } from './utils/as-error.js';

/**
 * System dependencies that can be injected into XState actors
 */
export interface MachineActorDependencies {
  emit?: (event: ActorMessage) => void;
  logger?: (msg: string, data?: unknown) => void;
  system?: unknown;
}

/**
 * Extended snapshot type for XState v5 compatibility
 */
interface XStateSnapshot {
  value?: unknown;
  context?: unknown;
  status?: string;
  error?: unknown;
  matches?: (state: string) => boolean;
  can?: (event: unknown) => boolean;
  hasTag?: (tag: string) => boolean;
  toJSON?: () => object;
  nextEvents?: string[];
}

interface MachineBinding<TMachine extends AnyStateMachine> {
  actor: Actor<TMachine>;
  nativeReporting: Subscription | undefined;
  terminalReadbackClaimed?: boolean;
}

/**
 * Wrapper around XState actors to provide ActorInstance compatibility.
 * This allows XState actors to be stored polymorphically with other actor types.
 *
 * The MachineActor manages the XState actor lifecycle and provides integration
 * with the actor system's features like event emission and logging.
 */
export class MachineActor<
  TMachine extends AnyStateMachine = AnyStateMachine,
  TDeps extends MachineActorDependencies = MachineActorDependencies,
> implements ActorInstance
{
  public readonly id: string;
  private binding?: MachineBinding<TMachine>;
  private snapshot: ActorSnapshot;
  private readonly machine: TMachine;
  private dependencies: TDeps;

  constructor(id: string, machine: TMachine, initialDeps: TDeps = {} as TDeps) {
    this.id = id;
    this.machine = machine;
    this.dependencies = initialDeps;

    // Initialize default snapshot
    this.snapshot = {
      value: 'idle',
      context: {},
      status: 'idle',
      error: undefined,
      matches: () => false,
      can: () => true,
      hasTag: () => false,
      toJSON: () => ({ value: 'idle', context: {} }),
    };
  }

  private commitSnapshot(
    binding: MachineBinding<TMachine>,
    state: SnapshotFrom<TMachine>,
    hostedError?: Error
  ): boolean {
    if (this.binding !== binding) return false;
    if ((state as XStateSnapshot).status === 'error' && hostedError === undefined) {
      // A nested or later send cannot republish the owner's terminal snapshot.
      // For a native fault, claim the first readback before it can run user code.
      if (binding.terminalReadbackClaimed) return false;
      binding.terminalReadbackClaimed = true;
    }
    const snapshot = this.buildSnapshot(state, hostedError);
    // Serialization and error inspection can run user code.
    if (this.binding !== binding) return false;
    this.snapshot = snapshot;
    return true;
  }

  private projectTransition(
    binding: MachineBinding<TMachine>,
    state: SnapshotFrom<TMachine>
  ): void {
    if (!this.commitSnapshot(binding, state)) return;
    const deps = this.dependencies;
    const emit = deps.emit;
    if (this.binding !== binding) return;
    if (emit) {
      const { value, context } = state as XStateSnapshot;
      const message = {
        type: 'xstate.transition',
        value,
        context,
        actorId: this.id,
        _timestamp: Date.now(),
        _version: '1.0.0',
      } as ActorMessage;
      if (this.binding !== binding) return;
      Reflect.apply(emit, deps, [message]);
    }

    if (this.binding !== binding) return;
    const logDeps = this.dependencies; // emit may also have updated dependencies.
    const logger = logDeps.logger;
    if (!logger || this.binding !== binding) return;
    const { value, status } = state as XStateSnapshot;
    const data = { actorId: this.id, value, status };
    if (this.binding === binding) Reflect.apply(logger, logDeps, ['State transition', data]);
  }

  /**
   * Start the XState actor
   */
  start(): void {
    if (this.binding) {
      return; // Already started
    }

    // Extend the machine with UPDATE_DEPS handler
    const machineWithDeps = this.machine.provide({
      actions: {
        updateDeps: assign({
          deps: ({ context }, event) => {
            // Type guard to check if this is an UPDATE_DEPS event
            if (
              event &&
              typeof event === 'object' &&
              'type' in event &&
              event.type === 'UPDATE_DEPS' &&
              'deps' in event
            ) {
              return {
                ...(context.deps || {}),
                ...(event.deps || {}),
              };
            }
            return context.deps || {};
          },
        }),
      },
    });

    // Create the actor with dependencies in the input
    const actor = createActor(machineWithDeps, {
      id: this.id,
      input: {
        ...this.machine.config.context,
        deps: this.dependencies,
      },
    }) as Actor<TMachine>;

    // XState 5.30 iterates a live observer set. Only the callback-free observer
    // may be removed and reinserted during delivery; projection stays in place.
    const binding: MachineBinding<TMachine> = { actor, nativeReporting: actor.subscribe({}) };
    this.binding = binding;
    actor.subscribe({
      next: (state) => this.projectTransition(binding, state),
      error() {
        // The outer hosted send reads the stored fault. Outside that window
        // nativeReporting's missing error callback preserves XState's own report.
      },
    });

    // Bridge XState v5 emitted events (emit(...) actions) into the actor system
    // so machine-authored domain events reach subscribers, UI subscribeEvent, and
    // the agent runtime — the same distribution path as ActorHandlerResult.emit.
    actor.on('*', (emitted: unknown) => {
      if (this.binding !== binding) return;
      const deps = this.dependencies;
      const emit = deps.emit;
      if (!emit || this.binding !== binding) return;
      if (typeof emitted === 'object' && emitted !== null && 'type' in emitted) {
        // Stamp the actor-message envelope so the event is delivered with its
        // payload intact (the system preserves recognized ActorMessages as-is
        // rather than nesting them under eventPayload).
        const message = {
          _timestamp: Date.now(),
          _version: '1.0.0',
          ...(emitted as Record<string, unknown>),
        } as ActorMessage;
        if (this.binding === binding) Reflect.apply(emit, deps, [message]);
      }
    });

    // Start the actor
    actor.start();
    this.commitSnapshot(binding, actor.getSnapshot());
  }

  /**
   * Send an event to the actor
   */
  send<T extends { type: string }>(event: T): void {
    const binding = this.binding;
    if (!binding) {
      throw new Error(`Actor ${this.id} not started`);
    }
    const { actor } = binding;
    // Nested sends share the outer window. A previously terminal actor cannot
    // acquire a new delivery fault either.
    const reporting =
      (actor.getSnapshot() as XStateSnapshot).status === 'active'
        ? binding.nativeReporting
        : undefined;
    if (reporting) {
      // Reserve normalization before native observers or error inspection can re-enter.
      binding.terminalReadbackClaimed = true;
      reporting.unsubscribe();
      binding.nativeReporting = undefined;
    }
    try {
      actor.send(event as EventFrom<TMachine>);
    } finally {
      // Even a retired mailbox can drain later if send only enqueued. Restore
      // its own reporting, never the replacement's and never a terminal actor's.
      if (reporting && (actor.getSnapshot() as XStateSnapshot).status === 'active') {
        binding.terminalReadbackClaimed = false;
        binding.nativeReporting = actor.subscribe({});
      }
    }

    const state = actor.getSnapshot();
    const native = state as XStateSnapshot;
    if (reporting && native.status === 'error') {
      const error =
        asError(native.error) ??
        new Error('XState action threw a non-Error value', { cause: native.error });
      this.commitSnapshot(binding, state, error);
      throw error; // The originating caller owns this fault even after replacement.
    }
    this.commitSnapshot(binding, state);
    if (!this.binding) throw new TypeError(`Actor ${this.id} was stopped during send`);
  }

  /**
   * Ask the actor a question and wait for a response
   */
  async ask<T>(_message: Message, _timeout?: number): Promise<T> {
    // For now, return a placeholder implementation
    // This will be properly implemented with the actor system integration
    throw new Error(`Ask pattern not yet implemented for MachineActor ${this.id}`);
  }

  /**
   * Stop the actor
   */
  stop(): void {
    const binding = this.binding;
    if (binding) {
      binding.actor.stop();
      if (this.binding !== binding) return;
      this.binding = undefined;

      // Reset snapshot
      this.snapshot = {
        value: 'idle',
        context: {},
        status: 'idle',
        error: undefined,
        matches: () => false,
        can: () => true,
        hasTag: () => false,
        toJSON: () => ({ value: 'idle', context: {} }),
      };
    }
  }

  /**
   * Update dependencies at runtime
   */
  updateDependencies(deps: Partial<TDeps>): void {
    this.dependencies = { ...this.dependencies, ...deps };

    // Send UPDATE_DEPS event if actor is running
    if (this.binding) {
      this.send({ type: 'UPDATE_DEPS', deps });
    }
  }

  /**
   * Get current snapshot
   */
  getSnapshot(): ActorSnapshot {
    return this.snapshot;
  }

  /**
   * Get current status
   */
  get status(): ActorStatus {
    return this.snapshot.status;
  }

  /**
   * Get actor type
   */
  getType(): 'machine' {
    return 'machine';
  }

  /**
   * Get the underlying XState actor
   */
  getXStateActor(): Actor<TMachine> | undefined {
    return this.binding?.actor;
  }

  /**
   * Get internal state for debugging
   */
  getInternalState(): unknown {
    return {
      type: 'machine',
      id: this.id,
      started: !!this.binding,
      xstateId: this.binding?.actor.id,
      snapshot: this.snapshot,
      dependencies: this.dependencies,
    };
  }

  /**
   * Build ActorSnapshot from XState snapshot
   */
  private buildSnapshot(
    xstateSnapshot: SnapshotFrom<TMachine>,
    hostedError?: Error
  ): ActorSnapshot {
    const snapshot = xstateSnapshot as XStateSnapshot;
    const serialized =
      typeof snapshot.toJSON === 'function' ? (snapshot.toJSON() as Record<string, unknown>) : {};
    const serializedValue = serialized.value;
    const serializedContext = serialized.context;

    // Determine status based on XState v5 snapshot
    let status: ActorStatus = 'idle';
    if (snapshot.status === 'active') {
      status = 'running';
    } else if (snapshot.status === 'done' || snapshot.status === 'stopped') {
      status = 'stopped';
    } else if (snapshot.status === 'error') {
      status = 'error';
    }

    return {
      value: snapshot.value ?? serializedValue ?? 'active',
      context: snapshot.context ?? serializedContext ?? {},
      status,
      error: hostedError ?? asError(snapshot.error),
      matches: (state: string) => {
        return typeof snapshot.matches === 'function' ? snapshot.matches(state) : false;
      },
      can: (event: ActorMessage | string) => {
        if (typeof snapshot.can === 'function') {
          const eventObject = typeof event === 'string' ? { type: event } : event;
          return snapshot.can(eventObject);
        }
        // Check nextEvents if available
        const eventType = typeof event === 'string' ? event : event.type;
        return Array.isArray(snapshot.nextEvents) ? snapshot.nextEvents.includes(eventType) : false;
      },
      hasTag: (tag: string) => {
        return typeof snapshot.hasTag === 'function' ? snapshot.hasTag(tag) : false;
      },
      toJSON: () => {
        return typeof snapshot.toJSON === 'function'
          ? snapshot.toJSON()
          : { value: snapshot.value, context: snapshot.context };
      },
    };
  }
}

/**
 * Type guard to check if an actor is a machine-based actor
 */
export function isMachineActor(actor: unknown): actor is MachineActor<AnyStateMachine> {
  return actor instanceof MachineActor;
}

/**
 * Create a MachineActor from an XState machine
 */
export function createMachineActor<
  T extends AnyStateMachine,
  D extends MachineActorDependencies = MachineActorDependencies,
>(id: string, machine: T, deps: D = {} as D): MachineActor<T, D> {
  return new MachineActor(id, machine, deps);
}
