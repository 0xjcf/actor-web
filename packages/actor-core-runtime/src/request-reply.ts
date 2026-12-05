import type { ActorRef } from './actor-ref.js';
import type { ActorMessage } from './actor-system.js';

declare const replyType: unique symbol;

/** Associate a command (or union of commands) with its reply. Adds no wire fields. */
export type ActorRequest<Message extends ActorMessage, Reply> = Message & {
  readonly [replyType]?: () => Reply;
};

/** Extract the declared reply, e.g. `ReplyOf<typeof message>` in a narrowed handler. */
export type ReplyOf<Message> = Message extends { readonly [replyType]?: () => infer Reply }
  ? Reply
  : never;

type MatchingCommand<Protocol, Kind> = Protocol extends ActorMessage
  ? Kind extends Protocol['type']
    ? Protocol
    : never
  : never;

/** Resolve replies against the actor's protocol, not the caller's message type. */
export type ActorReplyFor<
  Protocol extends ActorMessage,
  Command extends ActorMessage,
  Replies extends object = object,
> = string extends Protocol['type']
  ? unknown
  : Command extends ActorMessage
    ? Command['type'] extends keyof Replies
      ? Replies[Command['type']]
      : DeclaredReply<MatchingCommand<Protocol, Command['type']>>
    : never;

type DeclaredReply<Command> = [Command] extends [never]
  ? unknown
  : Command extends ActorMessage
    ? typeof replyType extends keyof Command
      ? ReplyOf<Command>
      : unknown
    : unknown;

/** Ask using the ref's command contract. Like ref.ask, this does not validate remote data. */
export function ask<
  Protocol extends ActorMessage,
  Replies extends object,
  const Command extends NoInfer<Protocol>,
>(
  ref: ActorRef<unknown, Protocol, Replies>,
  message: Command,
  timeout?: number
): Promise<ActorReplyFor<Protocol, Command, Replies>> {
  return ref.ask(message, timeout);
}
