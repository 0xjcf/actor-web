import type { ActorRef, StartedLocalRuntime, Topology, TopologyInput } from '@actor-web/runtime';
import { deriveDependencyId } from './dependency.js';
import type { DependencyDefinition, LatticeMessage, RegisteredDependency } from './protocol.js';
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

export function collectLatticeSubscriptions<TTopology extends LatticeTopologyActors>(
  topology: TTopology
) {
  const subscriptions = new Map<string, { from: string; to: string; events: string[] }>();

  for (const dependency of collectLatticeRegistrations(topology)) {
    const key = `${dependency.lattice}:${dependency.actorKey}`;
    if (subscriptions.has(key)) {
      continue;
    }
    subscriptions.set(key, {
      from: dependency.lattice,
      to: dependency.actorKey,
      events: ['DEPENDENCY_SATISFIED', 'ACTIVATION_TIMED_OUT'],
    });
  }

  return [...subscriptions.values()];
}

export async function wireLatticeRuntime<TTopology extends Topology<TopologyInput>>(
  runtime: StartedLocalRuntime<TTopology>,
  options: WireLatticeRuntimeOptions = {}
) {
  const registrations = collectLatticeRegistrations(runtime.topology);
  const subscriptions = collectLatticeSubscriptions(runtime.topology);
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

  for (const subscription of subscriptions) {
    const { ref: publisher, system } = resolveFixedActor(subscription.from);
    const { ref: subscriber } = resolveFixedActor(subscription.to);
    const teardown = await system.subscribe(publisher, {
      subscriber,
      events: [...subscription.events],
    });
    teardowns.push(teardown);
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

  return {
    registrations,
    latticeActors,
    teardowns,
    async stop() {
      for (const teardown of teardowns.reverse()) {
        await teardown();
      }
    },
  };
}
