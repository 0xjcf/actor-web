/**
 * Typed actor instance interface that properly carries context type
 */

import type { ActorInstance } from './actor-instance.js';
import type { ActorSnapshot } from './types.js';

/**
 * A typed version of ActorInstance that properly types getSnapshot
 */
export interface TypedActorInstance<TContext> extends Omit<ActorInstance, 'getSnapshot'> {
  getSnapshot(): ActorSnapshot<TContext>;
}

/**
 * OTP message handler receiving its typed context, not the runtime instance.
 */
export type TypedOTPMessageHandler<
  TMessage,
  TContext = unknown,
  TResponse = TContext,
  TDomainEvent = unknown,
> = (params: {
  readonly message: TMessage;
  readonly context: TContext;
}) =>
  | import('./otp-types.js').ActorHandlerResult<TContext, TResponse>
  | Promise<import('./otp-types.js').ActorHandlerResult<TContext, TResponse>>
  | import('./message-plan.js').MessagePlan<TDomainEvent>
  | Promise<import('./message-plan.js').MessagePlan<TDomainEvent>>
  | void
  | Promise<void>;
