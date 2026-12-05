import type { ActorEventSubscriptionOptions, ActorMessage } from '@actor-web/runtime';
import type { ActorReadModelSource, ActorSourceEvent } from '@actor-web/runtime/source';

/** Record live emitted events until closed, without owning the read-model source. */
export function collectActorEvents<TEvent extends ActorMessage>(
  source: Pick<ActorReadModelSource<unknown, TEvent>, 'subscribeEvent'>,
  options?: ActorEventSubscriptionOptions
): {
  events(): readonly ActorSourceEvent<TEvent>[];
  close(): void;
} {
  const events: ActorSourceEvent<TEvent>[] = [];
  let closed = false;
  const unsubscribe = source.subscribeEvent((event) => {
    if (!closed) {
      events.push(event);
    }
  }, options);

  return {
    events: () => events.slice(),
    close() {
      if (!closed) {
        closed = true;
        unsubscribe();
      }
    },
  };
}
