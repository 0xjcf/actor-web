import {
  type ActorMessage,
  type ActorRef,
  defineBehavior,
  type StartedLocalRuntime,
} from '@actor-web/runtime';
import type { Topology, TopologyInput } from '@actor-web/runtime/topology';
import { deriveDependencyId } from './dependency.js';
import type {
  DependencyDefinition,
  LatticeEvent,
  LatticeMessage,
  RegisteredDependency,
} from './protocol.js';
import { LATTICE_ACTOR_META, LATTICE_DEPENDENCIES_META } from './topology.js';

export interface LatticeRuntimeScheduler {
  readonly now: () => number;
  scheduleEvery(intervalMs: number, task: () => Promise<void> | void): () => Promise<void> | void;
}

export interface WireLatticeRuntimeOptions {
  readonly scheduler?: LatticeRuntimeScheduler;
  readonly timeoutCheckIntervalMs?: number | false;
}

const defaultScheduler: LatticeRuntimeScheduler = {
  now: () => Date.now(),
  scheduleEvery(intervalMs, task) {
    const timer = setInterval(() => {
      void Promise.resolve(task()).catch(() => undefined);
    }, intervalMs);
    return () => clearInterval(timer);
  },
};

function reportTimeoutCheckError(actorKey: string, error: unknown) {
  console.error(`[actor-web/lattice] Failed CHECK_ACTIVATION_TIMEOUTS for "${actorKey}".`, error);
}

function isLatticeActorDefinition(definition: unknown): boolean {
  return (
    typeof definition === 'object' &&
    definition !== null &&
    LATTICE_ACTOR_META in (definition as Record<string, unknown>)
  );
}

type LatticeTopologyActors = { readonly actors: Readonly<Record<string, object>> };
type Notification = Exclude<LatticeEvent, { type: 'ARTIFACT_PUBLISHED' }>;
const notificationTypes = ['DEPENDENCY_SATISFIED', 'ACTIVATION_TIMED_OUT'] as const;

export function collectLatticeActors<TTopology extends LatticeTopologyActors>(
  topology: TTopology
): readonly string[] {
  return Object.entries(topology.actors)
    .filter(([, definition]) => isLatticeActorDefinition(definition))
    .map(([actorKey]) => actorKey);
}

export function collectLatticeRegistrations<TTopology extends LatticeTopologyActors>(
  topology: TTopology
): readonly RegisteredDependency[] {
  return Object.entries(topology.actors).flatMap(([actorKey, definition]) => {
    const dependencies = (definition as unknown as Record<string, unknown>)[
      LATTICE_DEPENDENCIES_META
    ] as readonly DependencyDefinition[] | undefined;

    return (dependencies ?? []).map((dependency) => ({
      ...dependency,
      actorKey,
      dependencyId:
        dependency.id ??
        deriveDependencyId(dependency.lattice, actorKey, dependency.requires, dependency.mode),
      mode: dependency.mode ?? 'once',
    }));
  });
}

function groupRecipients(registrations: readonly RegisteredDependency[]) {
  const recipients = new Map<string, Set<string>>();
  for (const { lattice, actorKey } of registrations) {
    const keys = recipients.get(lattice) ?? new Set<string>();
    keys.add(actorKey);
    recipients.set(lattice, keys);
  }
  return recipients;
}

/** Inspect logical delivery edges; wiring routes them by actor key, not just event type. */
export function collectLatticeSubscriptions<TTopology extends LatticeTopologyActors>(
  topology: TTopology
) {
  return [...groupRecipients(collectLatticeRegistrations(topology))].flatMap(([from, keys]) =>
    [...keys].map((to) => ({ from, to, events: [...notificationTypes] }))
  );
}

export async function wireLatticeRuntime<TTopology extends Topology<TopologyInput>>(
  runtime: StartedLocalRuntime<TTopology>,
  options: WireLatticeRuntimeOptions = {}
) {
  const registrations = collectLatticeRegistrations(runtime.topology);
  const latticeActors = collectLatticeActors(runtime.topology);
  const teardowns: Array<() => Promise<void> | void> = [];
  const resolveFixedActor = (key: string) => {
    const descriptor = runtime.topology.actors[key];
    const owner = descriptor && runtime.nodes[descriptor.node];
    const handle = owner?.actors[key];
    if (owner && handle && 'get' in handle) {
      const ref = handle.get();
      if (ref) return { ref: ref as unknown as ActorRef, system: owner.system };
    }
    throw new Error(`Actor-Web local runtime did not start actor "${key}".`);
  };

  const sendToLattice = (key: string, message: LatticeMessage) => {
    const handle = runtime.actors[key];
    if (!handle || !('send' in handle)) {
      throw new Error(`Actor-Web lattice requires a fixed actor "${key}".`);
    }
    return (handle as unknown as { send(message: LatticeMessage): Promise<void> }).send(message);
  };

  const stop = async () => {
    const errors = [];
    for (const teardown of teardowns.splice(0).reverse()) {
      try {
        await teardown();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Failed to stop Lattice wiring.');
  };

  try {
    for (const [from, keys] of groupRecipients(registrations)) {
      const { ref: publisher, system } = resolveFixedActor(from);
      const routes = new Map<string, ActorRef>();
      for (const key of keys) {
        const { ref, system: owner } = resolveFixedActor(key);
        // Use the publisher's view of remote recipients so sends still cross the transport.
        const target = owner === system ? ref : await system.lookup(ref.address);
        if (!target) throw new Error(`Lattice "${from}" cannot reach actor "${key}".`);
        routes.set(key, target);
      }

      // Core subscriptions broadcast by type. Only the router subscribes; consumers
      // receive ordinary tells, selected by topology key (not actor ID or address).
      const router = await system.spawn(
        defineBehavior<ActorMessage<Notification>>().onMessage(async ({ message }) => {
          if (!notificationTypes.includes(message.type) || message.lattice !== from) return;
          const target = routes.get(message.actorKey);
          if (!target) return;
          const { _correlationId: _subscriptionDelivery, ...notification } = message;
          try {
            await target.send(notification);
          } catch (error) {
            // No ACK: the lattice can retry without restarting the router for other actors.
            console.error(
              `[actor-web/lattice] Failed to route "${message.activationId}" to "${message.actorKey}".`,
              error
            );
          }
          return { reply: true };
        })
      );
      teardowns.push(() => router.stop());
      teardowns.push(
        await system.subscribe(publisher, { subscriber: router, events: notificationTypes })
      );
    }

    if (options.timeoutCheckIntervalMs !== false && latticeActors.length > 0) {
      const intervalMs = options.timeoutCheckIntervalMs ?? 1_000;
      const scheduler = options.scheduler ?? defaultScheduler;
      const stopTimeoutChecks = scheduler.scheduleEvery(intervalMs, async () => {
        const now = scheduler.now();
        const results = await Promise.allSettled(
          latticeActors.map(async (actorKey) => {
            await sendToLattice(actorKey, {
              type: 'CHECK_ACTIVATION_TIMEOUTS',
              now,
            });
            return actorKey;
          })
        );

        results.forEach((result, index) => {
          if (result.status === 'rejected') {
            reportTimeoutCheckError(latticeActors[index] ?? 'unknown', result.reason);
          }
        });
      });
      teardowns.push(stopTimeoutChecks);
    }

    for (const registration of registrations) {
      await sendToLattice(registration.lattice, {
        type: 'REGISTER_DEPENDENCY',
        dependency: registration,
        registeredAt: Date.now(),
      });
    }
  } catch (error) {
    await stop();
    throw error;
  }
  return { registrations, latticeActors, teardowns, stop };
}
