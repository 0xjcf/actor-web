import type { ActorBehavior, ActorMessage } from './actor-system.js';
import type { PureActorBehavior } from './pure-behavior-handler.js';

// The runtime and topology entry points may come from separately bundled modules.
const runtimeDispatch = Symbol.for('@actor-web/runtime/private-dispatch');

// Only a builder can produce a behavior carrying a tool registry type.
export const behaviorToolType = Symbol('@actor-web/runtime/behavior-tool-type');

export function requiresRuntimeTurn(): never {
  throw new Error('This behavior requires a live actor. Send the message to its actor ref.');
}

export function attachRuntimeDispatch<TBehavior extends object, TMessage, TEvent>(
  behavior: TBehavior,
  dispatch: PureActorBehavior<TMessage, TEvent>
): TBehavior {
  Object.defineProperty(behavior, runtimeDispatch, { value: dispatch });
  return behavior;
}

/** Infrastructure actors are spawnable, but cannot be invoked as public callbacks. */
export function internalBehavior<TMessage = ActorMessage, TEvent = unknown>(
  config: PureActorBehavior<TMessage, TEvent> &
    Pick<ActorBehavior<TMessage, TEvent>, 'context' | 'supervisionStrategy'>
): ActorBehavior<TMessage, TEvent> {
  const { onMessage, onStart, onStop, ...metadata } = config;
  return attachRuntimeDispatch(
    { ...metadata, onMessage: requiresRuntimeTurn },
    { onMessage, onStart, onStop }
  );
}

export function resolveRuntimeDispatch<TMessage, TEvent>(
  behavior: ActorBehavior<TMessage, TEvent>
): PureActorBehavior<TMessage, TEvent> {
  const dispatch: PureActorBehavior<TMessage, TEvent> | undefined = Reflect.get(
    behavior,
    runtimeDispatch
  );
  return (
    dispatch ?? {
      onMessage: ({ message, context }) => behavior.onMessage({ message, context }),
      onStart: behavior.onStart && (() => behavior.onStart?.()),
      onStop: behavior.onStop && (() => behavior.onStop?.()),
    }
  );
}
