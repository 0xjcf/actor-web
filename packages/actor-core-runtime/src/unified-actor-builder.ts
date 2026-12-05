/**
 * @module actor-core/runtime/unified-actor-builder
 * @description Unified actor creation API that bridges context and machine patterns
 *
 * This builder provides a single API for all actor patterns:
 * - Stateless actors (return void or MessagePlan)
 * - Context-based actors (return ActorHandlerResult)
 * - Machine-based actors (XState integration)
 * - Hybrid actors (combine all patterns)
 */

import type { AnyStateMachine, ContextFrom } from 'xstate';
import type { ActorInstance } from './actor-instance.js';
import type {
  ActorBehavior,
  ActorMessage,
  BehaviorMessageParams,
  JsonValue,
} from './actor-system.js';
import {
  type ActorToolbox,
  type ActorToolRegistry,
  restrictActorToolbox,
  type UntypedActorToolRegistry,
} from './actor-tools.js';
import {
  attachRuntimeDispatch,
  behaviorToolType,
  requiresRuntimeTurn,
} from './internal-behavior.js';
import { registerMachineWithBehavior } from './machine-registry.js';
import type { DomainEvent, MessagePlan } from './message-plan.js';
import type { ActorHandlerResult } from './otp-types.js';
import type { PureMessageHandler } from './pure-behavior-handler.js';
import type { ActorReplyFor } from './request-reply.js';

/**
 * Unified message handler that supports all return patterns
 * Can return:
 * - ActorHandlerResult (state update + optional emit/reply)
 * - MessagePlan (declarative communication)
 * - DomainEvent (direct event emission)
 * - void/undefined (no action)
 */
export type UnifiedMessageHandler<
  TMsg,
  TCtx,
  _TEmitted,
  TTools extends ActorToolRegistry = never,
  TReply = unknown,
> = (params: BehaviorMessageParams<TMsg, TCtx, TTools>) =>
  | ActorHandlerResult<TCtx, TReply>
  | DomainEvent
  | MessagePlan<DomainEvent>
  | undefined
  | void
  | Promise<
      | ActorHandlerResult<TCtx, TReply>
      | DomainEvent
      | MessagePlan<DomainEvent>
      | undefined
      // biome-ignore lint/suspicious/noConfusingVoidType: void allows handlers to not return anything for better DX
      | void
    >;

export type UnifiedTransitionHandler<
  TMsg extends ActorMessage,
  TType extends TMsg['type'],
  TCtx,
  TEmitted,
  TTools extends ActorToolRegistry = never,
> = UnifiedMessageHandler<Extract<TMsg, { type: TType }>, TCtx, TEmitted, TTools>;

export type UnifiedTransitionHandlers<
  TMsg extends ActorMessage,
  TCtx,
  TEmitted,
  TTools extends ActorToolRegistry = never,
> = {
  readonly [TType in TMsg['type']]?: UnifiedTransitionHandler<TMsg, TType, TCtx, TEmitted, TTools>;
};

type KeyedMessageHandlers<
  TMsg extends ActorMessage,
  TCtx,
  TEmitted,
  TTools extends ActorToolRegistry,
> = {
  readonly [K in TMsg['type']]: KeyedMessageHandler<
    MessageForKind<TMsg, K>,
    TCtx,
    TEmitted,
    TTools,
    ActorReplyFor<TMsg, { type: K }>
  >;
};

type MessageForKind<TMsg extends ActorMessage, Kind extends string> = TMsg extends ActorMessage
  ? Kind extends TMsg['type']
    ? TMsg & { readonly type: Kind }
    : never
  : never;

type KeyedMessageHandler<TMsg, TCtx, TEmitted, TTools extends ActorToolRegistry, TReply> = (
  params: Parameters<UnifiedMessageHandler<TMsg, TCtx, TEmitted, TTools>>[0]
) => KeyedMessageResult<TCtx, TReply> | Promise<KeyedMessageResult<TCtx, TReply>>;

type KeyedMessageResult<TCtx, TReply> = unknown extends TReply
  ?
      | ((ActorHandlerResult<TCtx, unknown> | DomainEvent | MessagePlan<DomainEvent>) & {
          readonly behavior?: never;
        })
      // biome-ignore lint/suspicious/noConfusingVoidType: handlers without a declared reply may return nothing
      | void
  : ActorHandlerResult<TCtx, TReply> & { readonly reply: TReply; readonly behavior?: never };

// A context-only branch may auto-reply with context instead of the explicit payload.
type ExplicitReply<T> = [T] extends [{ reply: infer TReply }]
  ? undefined extends TReply
    ? unknown
    : TReply
  : unknown;
type HandlerReply<T> = T extends (...args: never[]) => infer R
  ? ExplicitReply<Awaited<R>>
  : unknown;

type KeyedReplies<THandlers> = {
  readonly [K in keyof THandlers]: HandlerReply<THandlers[K]>;
};

export interface ActorFSMTransitionParams<TMsg extends ActorMessage, TCtx, TState extends string> {
  readonly message: TMsg;
  readonly state: TState;
  readonly context: TCtx;
}

export type ActorFSMTransitionTarget<TMsg extends ActorMessage, TCtx, TState extends string> =
  | TState
  | ((params: ActorFSMTransitionParams<TMsg, TCtx, TState>) => TState);

export interface ActorFSMTransition<TMsg extends ActorMessage, TCtx, TState extends string> {
  readonly target: ActorFSMTransitionTarget<TMsg, TCtx, TState>;
  readonly guard?: (params: ActorFSMTransitionParams<TMsg, TCtx, TState>) => boolean;
  readonly metadata?: Record<string, JsonValue>;
}

export type ActorFSMTransitionInput<TMsg extends ActorMessage, TCtx, TState extends string> =
  | ActorFSMTransitionTarget<TMsg, TCtx, TState>
  | ActorFSMTransition<TMsg, TCtx, TState>;

export type ActorFSMStateConfig<TMsg extends ActorMessage, TCtx, TState extends string> = {
  readonly on?: {
    readonly [TType in TMsg['type']]?: ActorFSMTransitionInput<
      Extract<TMsg, { type: TType }>,
      TCtx,
      TState
    >;
  };
};

export interface ActorFSMDefinition<
  TMsg extends ActorMessage,
  TCtx = unknown,
  TState extends string = string,
> {
  readonly initial: TState;
  readonly states: {
    readonly [TKey in TState]: ActorFSMStateConfig<TMsg, TCtx, TState>;
  };
}

export interface ActorTransitionErrorValue {
  readonly ok: false;
  readonly error: {
    readonly code: 'INVALID_TRANSITION';
    readonly messageType: string;
    readonly state: string;
    readonly allowedTransitions: readonly string[];
  };
}

/**
 * Internal spec for building actors
 */
export interface ActorSpec<
  TMsg extends ActorMessage,
  TCtx,
  TEmitted,
  TTools extends ActorToolRegistry = never,
> {
  readonly initialContext?: TCtx;
  readonly handler?: UnifiedMessageHandler<TMsg, TCtx, TEmitted, TTools>;
  readonly transitionHandlers?: UnifiedTransitionHandlers<TMsg, TCtx, TEmitted, TTools>;
  readonly fsm?: ActorFSMDefinition<TMsg, TCtx, string>;
  readonly startHandler?: () => void | Promise<void>;
  readonly stopHandler?: () => void | Promise<void>;
  readonly machine?: AnyStateMachine;
}

interface ToolScope {
  readonly toolsEnabled?: boolean;
  readonly toolNames?: ReadonlySet<string>;
}

export type BuiltActorBehavior<
  TMsg extends ActorMessage,
  TCtx,
  TEmitted,
  TTools extends ActorToolRegistry,
  TReplies extends object,
> = ActorBehavior<TMsg, TEmitted, TTools, TCtx> & {
  readonly __contextType: TCtx;
  readonly __messageType: TMsg;
  readonly __emittedType: TEmitted;
  readonly __replyTypes: TReplies;
};

/**
 * Unified Actor Builder that supports all actor patterns
 */
export class UnifiedActorBuilder<
  TMsg extends ActorMessage,
  TEmitted,
  TCtx,
  TTools extends ActorToolRegistry = never,
  TReplies extends object = object,
> {
  // Phantom type carriers so an un-built builder passed directly as a topology
  // `behavior` still exposes its context/message/emitted types to the
  // ActorWebBehavior* inference helpers. `declare` emits no runtime field.
  declare readonly __contextType: TCtx;
  declare readonly __messageType: TMsg;
  declare readonly __emittedType: TEmitted;
  declare readonly __replyTypes: TReplies;
  declare readonly [behaviorToolType]: TTools;

  private constructor(
    private readonly spec: ActorSpec<TMsg, TCtx, TEmitted, TTools> & ToolScope = {}
  ) {}

  /**
   * Create a new builder instance
   */
  static define<TMsg extends ActorMessage, TEmitted = unknown>(): UnifiedActorBuilder<
    TMsg,
    TEmitted,
    unknown
  > {
    return new UnifiedActorBuilder<TMsg, TEmitted, unknown>();
  }

  /**
   * Set initial context for the actor
   */
  withContext<NewCtx>(context: NewCtx): UnifiedActorBuilder<TMsg, TEmitted, NewCtx, TTools> {
    return new UnifiedActorBuilder<TMsg, TEmitted, NewCtx, TTools>({
      initialContext: context,
      toolsEnabled: this.spec.toolsEnabled,
      toolNames: this.spec.toolNames,
      // Don't copy the handler as it has the wrong context type
      startHandler: this.spec.startHandler,
      stopHandler: this.spec.stopHandler,
      machine: this.spec.machine,
    });
  }

  /**
   * Attach an XState machine for state management
   * Extracts the context type from the machine for proper type inference
   */
  withMachine<TMachine extends AnyStateMachine>(
    machine: TMachine
  ): UnifiedActorBuilder<TMsg, TEmitted, ContextFrom<TMachine>, TTools> {
    if (this.spec.fsm) {
      throw new Error('withMachine(...) and withFSM(...) cannot be used together.');
    }

    return new UnifiedActorBuilder<TMsg, TEmitted, ContextFrom<TMachine>, TTools>({
      initialContext: machine.config.context as ContextFrom<TMachine>,
      toolsEnabled: this.spec.toolsEnabled,
      toolNames: this.spec.toolNames,
      // Don't copy handlers as they have the wrong context type
      startHandler: this.spec.startHandler,
      stopHandler: this.spec.stopHandler,
      machine,
    });
  }

  /**
   * Attach a lightweight Actor-Web FSM constraint map.
   *
   * The FSM is intentionally pure and synchronous. I/O, tools, emits, replies,
   * and context updates belong in onTransition handlers.
   */
  withFSM<TState extends string>(
    fsm: ActorFSMDefinition<TMsg, TCtx, TState>
  ): UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools, TReplies> {
    if (this.spec.machine) {
      throw new Error('withMachine(...) and withFSM(...) cannot be used together.');
    }

    return new UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools, TReplies>({
      ...this.spec,
      fsm: fsm as ActorFSMDefinition<TMsg, TCtx, string>,
    });
  }

  /**
   * Narrow the behavior toolbox to the runtime tool registry supplied by the
   * node runner. This remains the standalone escape hatch when a behavior is
   * defined outside Actor-Web topology helpers. Topology-authored actors can
   * instead use actor.withTools<TRegistry>() so the actor's declared allowlist
   * drives the narrowed toolbox automatically.
   */
  withTools<NewTools extends ActorToolRegistry = UntypedActorToolRegistry>(
    names?: readonly string[]
  ): UnifiedActorBuilder<TMsg, TEmitted, TCtx, NewTools, TReplies> {
    const prior = this.spec.toolNames;
    const toolNames = names ? new Set(names.filter((name) => !prior || prior.has(name))) : prior;
    return new UnifiedActorBuilder<TMsg, TEmitted, TCtx, NewTools, TReplies>({
      ...this.spec,
      toolsEnabled: true,
      toolNames,
    } as unknown as ActorSpec<TMsg, TCtx, TEmitted, NewTools>);
  }

  /**
   * Set the message handler
   */
  onMessage(
    handler: UnifiedMessageHandler<TMsg, TCtx, TEmitted, TTools>
  ): UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools> {
    return new UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools>({
      ...this.spec,
      transitionHandlers: undefined,
      handler,
    });
  }

  /** Register handlers by command type so each command's explicit reply can be inferred. */
  on<THandlers extends KeyedMessageHandlers<TMsg, TCtx, TEmitted, TTools>>(
    handlers: THandlers & Record<Exclude<keyof THandlers, TMsg['type']>, never>
  ): UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools, KeyedReplies<THandlers>> {
    const table: KeyedMessageHandlers<TMsg, TCtx, TEmitted, TTools> = { ...handlers };
    return new UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools, KeyedReplies<THandlers>>({
      ...this.spec,
      transitionHandlers: undefined,
      handler: (params) => {
        const kind = params.message.type as TMsg['type'];
        // Dynamic callers can still send undeclared commands. Never dispatch to the prototype.
        if (!Object.hasOwn(table, kind)) return;
        const handler = table[kind] as UnifiedMessageHandler<TMsg, TCtx, TEmitted, TTools>;
        return handler(params);
      },
    });
  }

  /**
   * Set machine-aware transition handlers keyed by message type.
   *
   * When a transition handler exists for an incoming message, the builder checks
   * the attached XState machine before running side effects. Messages without a
   * transition handler fall back to onMessage when one is provided.
   */
  onTransition(
    handlers: UnifiedTransitionHandlers<TMsg, TCtx, TEmitted, TTools>
  ): UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools> {
    if (!this.spec.machine && !this.spec.fsm) {
      throw new Error('onTransition(...) requires withMachine(...) or withFSM(...).');
    }

    return new UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools>({
      ...this.spec,
      transitionHandlers: handlers,
    });
  }

  /**
   * Set the start handler
   */
  onStart(
    handler: () => void | Promise<void>
  ): UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools, TReplies> {
    return new UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools, TReplies>({
      ...this.spec,
      startHandler: handler,
    });
  }

  /**
   * Set the stop handler
   */
  onStop(
    handler: () => void | Promise<void>
  ): UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools, TReplies> {
    return new UnifiedActorBuilder<TMsg, TEmitted, TCtx, TTools, TReplies>({
      ...this.spec,
      stopHandler: handler,
    });
  }

  /**
   * Build the actor behavior
   * Returns a properly typed ActorBehavior that includes phantom types for inference
   */
  build(): BuiltActorBehavior<TMsg, TCtx, TEmitted, TTools, TReplies> {
    if (this.spec.transitionHandlers && !this.spec.machine && !this.spec.fsm) {
      throw new Error('onTransition(...) requires withMachine(...) or withFSM(...).');
    }

    // A machine/FSM-backed actor needs no handlers: synthesize a default dispatcher
    // that runs each legal transition and resolves ask(...) with { value, context }.
    // Explicit onMessage/onTransition handlers, when present, take precedence; any
    // event without an explicit handler falls through to this same default.
    const { handler, transitionHandlers, machine, fsm, toolsEnabled, toolNames } = this.spec;
    if (!handler && !machine && !fsm) {
      throw new Error(
        'A handler is required. Call on(...), onMessage(...), withMachine(...) or withFSM(...) before build().'
      );
    }

    const gated = !!transitionHandlers || !handler;
    const transitions =
      gated && fsm
        ? createFSMTransitionDispatcher(fsm, transitionHandlers ?? {}, handler)
        : gated && machine
          ? createTransitionDispatcher(machine, transitionHandlers ?? {}, handler)
          : undefined;
    const publicHandler = transitions ? requiresRuntimeTurn : (handler ?? requiresRuntimeTurn);
    // Caller-provided context comes from this actor's snapshot; a toolbox is always
    // the intersection of its declaration and the execution host's effective grant.
    const project = (source: { message: TMsg; context: unknown; tools?: unknown }) => {
      const { message, context, tools } = source;
      if (toolsEnabled && !tools)
        throw new Error('A tool-enabled behavior requires a host toolbox.');
      return (
        toolsEnabled && tools
          ? {
              message,
              context,
              tools: toolNames
                ? restrictActorToolbox(tools as ActorToolbox<ActorToolRegistry>, toolNames)
                : tools,
            }
          : { message, context }
      ) as BehaviorMessageParams<TMsg, TCtx, TTools>;
    };
    const builtBehavior = {
      [behaviorToolType]: this[behaviorToolType],
      onMessage: (params: BehaviorMessageParams<TMsg, TCtx, TTools>) =>
        publicHandler(project(params)),
      onStart: this.spec.startHandler,
      onStop: this.spec.stopHandler,
      context:
        this.spec.initialContext !== undefined
          ? (this.spec.initialContext as unknown as JsonValue)
          : undefined,
      types: {
        message: undefined as TMsg | undefined,
        emitted: undefined as TEmitted | undefined,
      },
      __contextType: this.spec.initialContext as TCtx,
      __messageType: {} as TMsg,
      __emittedType: this.__emittedType,
      __replyTypes: this.__replyTypes,
    };

    attachRuntimeDispatch(builtBehavior, {
      onMessage: (turn: Parameters<PureMessageHandler<TMsg>>[0]) => {
        const params = project({ message: turn.message, context: turn.context, tools: turn.tools });
        return transitions ? transitions(turn.actor, params) : publicHandler(params);
      },
      onStart: this.spec.startHandler && (() => this.spec.startHandler?.()),
      onStop: this.spec.stopHandler && (() => this.spec.stopHandler?.()),
    });

    // Register the machine when transition handlers drive it, or when no explicit
    // handler was supplied (the synthesized default dispatcher drives the machine).
    // A withMachine(...) + onMessage(...) actor keeps its prior behavior (the
    // onMessage handler owns dispatch; the machine is not auto-registered).
    if (this.spec.machine && (this.spec.transitionHandlers || !this.spec.handler)) {
      registerMachineWithBehavior(
        builtBehavior as unknown as ActorBehavior<TMsg, TEmitted>,
        this.spec.machine
      );
    }

    return builtBehavior;
  }
}

function createTransitionDispatcher<
  TMsg extends ActorMessage,
  TCtx,
  TEmitted,
  TTools extends ActorToolRegistry,
>(
  machine: AnyStateMachine | undefined,
  handlers: UnifiedTransitionHandlers<TMsg, TCtx, TEmitted, TTools>,
  fallback: UnifiedMessageHandler<TMsg, TCtx, TEmitted, TTools> | undefined
) {
  return async (actor: ActorInstance, params: BehaviorMessageParams<TMsg, TCtx, TTools>) => {
    const handler = (
      Object.hasOwn(handlers, params.message.type)
        ? handlers[params.message.type as TMsg['type']]
        : undefined
    ) as UnifiedMessageHandler<TMsg, TCtx, TEmitted, TTools> | undefined;

    // No per-event transition handler: defer to the onMessage fallback, which
    // handles queries / non-transition messages without transition gating.
    if (!handler && fallback) {
      return fallback(params);
    }

    if (!machine) {
      throw new Error(
        `Actor transition "${params.message.type}" requires withMachine(...) before onTransition(...).`
      );
    }

    const snapshot = actor.getSnapshot();
    if (!snapshot.can(params.message)) {
      return createInvalidTransitionResult<TCtx>(
        params.message,
        String(snapshot.value),
        getAllowedTransitionsFromSnapshot(snapshot)
      );
    }

    actor.send(params.message);

    if (handler) {
      return handler(params);
    }

    // No handler and no fallback: default to transition + resolve ask(...) with
    // the post-transition snapshot.
    const resolved = actor.getSnapshot();
    return {
      reply: { value: resolved.value, context: resolved.context },
    } as ActorHandlerResult<TCtx, unknown>;
  };
}

function createFSMTransitionDispatcher<
  TMsg extends ActorMessage,
  TCtx,
  TEmitted,
  TTools extends ActorToolRegistry,
>(
  fsm: ActorFSMDefinition<TMsg, TCtx>,
  handlers: UnifiedTransitionHandlers<TMsg, TCtx, TEmitted, TTools>,
  fallback: UnifiedMessageHandler<TMsg, TCtx, TEmitted, TTools> | undefined
) {
  const actorStates = new WeakMap<ActorInstance, string>();

  return async (actor: ActorInstance, params: BehaviorMessageParams<TMsg, TCtx, TTools>) => {
    const { context } = params;
    const handler = (
      Object.hasOwn(handlers, params.message.type)
        ? handlers[params.message.type as TMsg['type']]
        : undefined
    ) as UnifiedMessageHandler<TMsg, TCtx, TEmitted, TTools> | undefined;

    // No per-event transition handler: defer to the onMessage fallback, which
    // handles queries / non-transition messages without transition gating.
    if (!handler && fallback) {
      return fallback(params);
    }

    const currentState = actorStates.get(actor) ?? fsm.initial;
    const stateConfig = fsm.states[currentState];
    const transition =
      stateConfig?.on && Object.hasOwn(stateConfig.on, params.message.type)
        ? stateConfig.on[params.message.type as TMsg['type']]
        : undefined;
    const allowedTransitions = Object.keys(stateConfig?.on ?? {});

    if (!transition) {
      return createInvalidTransitionResult<TCtx>(params.message, currentState, allowedTransitions);
    }

    const normalizedTransition: ActorFSMTransition<TMsg, TCtx, string> =
      typeof transition === 'string' || typeof transition === 'function'
        ? ({ target: transition } as ActorFSMTransition<TMsg, TCtx, string>)
        : (transition as ActorFSMTransition<TMsg, TCtx, string>);
    const transitionParams = {
      message: params.message,
      state: currentState,
      context,
    } as ActorFSMTransitionParams<TMsg, TCtx, string>;

    if (normalizedTransition.guard && !normalizedTransition.guard(transitionParams)) {
      return createInvalidTransitionResult<TCtx>(params.message, currentState, allowedTransitions);
    }

    const target =
      typeof normalizedTransition.target === 'function'
        ? normalizedTransition.target(transitionParams)
        : normalizedTransition.target;
    actorStates.set(actor, target);

    // No explicit handler or onMessage fallback: default to transition +
    // resolve ask(...) with the new FSM state and unchanged context.
    if (!handler) {
      return {
        reply: { value: target, context },
      } as ActorHandlerResult<TCtx, unknown>;
    }

    return handler(params);
  };
}

function createInvalidTransitionResult<TCtx>(
  message: ActorMessage,
  state: string,
  allowedTransitions: readonly string[]
): ActorHandlerResult<TCtx, ActorTransitionErrorValue> {
  const error: ActorTransitionErrorValue = {
    ok: false,
    error: {
      code: 'INVALID_TRANSITION',
      messageType: message.type,
      state,
      allowedTransitions,
    },
  };

  return {
    reply: error,
    emit: [
      {
        type: 'ACTOR_TRANSITION_REJECTED',
        messageType: message.type,
        state,
        allowedTransitions,
      },
    ],
  } as ActorHandlerResult<TCtx, ActorTransitionErrorValue>;
}

function getAllowedTransitionsFromSnapshot(snapshot: { toJSON(): object }): readonly string[] {
  const serialized = snapshot.toJSON() as { nextEvents?: unknown };
  return Array.isArray(serialized.nextEvents)
    ? serialized.nextEvents.filter((event): event is string => typeof event === 'string')
    : [];
}

/**
 * Main export - unified actor definition function
 */
export function defineBehavior<
  TMsg extends ActorMessage = ActorMessage,
  TEmitted = unknown,
>(): UnifiedActorBuilder<TMsg, TEmitted, unknown> {
  return UnifiedActorBuilder.define<TMsg, TEmitted>();
}

export function defineFSM<
  TMsg extends ActorMessage,
  TCtx = unknown,
  TState extends string = string,
>(fsm: ActorFSMDefinition<TMsg, TCtx, TState>): ActorFSMDefinition<TMsg, TCtx, TState> {
  return fsm;
}
