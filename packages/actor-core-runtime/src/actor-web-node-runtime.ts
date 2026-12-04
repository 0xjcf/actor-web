import type { ActorRef } from './actor-ref.js';
import type { ActorBehavior, ActorMessage, ActorSystem } from './actor-system.js';
import type { SupervisorGroupConfig } from './actor-system-impl.js';
import type { ActorToolRegistry } from './actor-tools.js';
import { Logger } from './logger.js';
import type {
  ActorDescriptor,
  ActorInstanceParams,
  ActorRefOf,
  NodeDefinition,
  Topology,
  TopologyInput,
} from './topology.js';
import { parse } from './utils/factories.js';

const log = Logger.namespace('ACTOR_WEB_NODE_RUNTIME');

export type ActorWebNodeActorMap = Map<string, ActorRef>;

export function getActorWebNodeActor<
  TTopology extends Topology<TopologyInput>,
  TKey extends keyof TTopology['actors'] & string,
>(
  topology: TTopology,
  actors: ActorWebNodeActorMap,
  key: TKey
): ActorRefOf<TTopology['actors'][TKey]> | undefined {
  if (!Object.hasOwn(topology.actors, key)) return undefined;
  // Only refs materialized from this topology (or resolved at their declared address)
  // enter the registry under this key.
  return actors.get(key) as ActorRefOf<TTopology['actors'][TKey]> | undefined;
}

export type NodeActorHandle<TActor> = ActorInstanceParams<TActor> extends never
  ? {
      get(): ActorRefOf<TActor> | undefined;
      require(): ActorRefOf<TActor>;
    }
  : {
      instance(params: ActorInstanceParams<TActor>): Promise<ActorRefOf<TActor>>;
    };

/**
 * Low-level actor handles for a single started topology node.
 * Product proofs that want projection-friendly local read-model/command sources
 * should use startRuntime(...) from actor-web-client instead of
 * adapting these handles by hand.
 */
export type NodeActorHandles<TTopology extends Topology<TopologyInput>> = {
  readonly [K in keyof TTopology['actors']]: NodeActorHandle<TTopology['actors'][K]>;
};

export function getActorWebNodeDefinition<TTopology extends Topology<TopologyInput>>(
  topology: TTopology,
  nodeKey: keyof TTopology['nodes'] & string
): NodeDefinition {
  const nodeDefinition = topology.nodes[nodeKey];
  if (!nodeDefinition) {
    throw new Error(`Unknown Actor-Web node "${nodeKey}".`);
  }

  return nodeDefinition;
}

export function getOwnedActorWebActors<TTopology extends Topology<TopologyInput>>(
  topology: TTopology,
  nodeKey: keyof TTopology['nodes'] & string
): Array<[keyof TTopology['actors'] & string, ActorDescriptor]> {
  return Object.entries(topology.actors).filter(([, actorDescriptor]) => {
    return actorDescriptor.node === nodeKey;
  }) as Array<[keyof TTopology['actors'] & string, ActorDescriptor]>;
}

export function materializeActorWebBehavior(
  actorDescriptor: ActorDescriptor,
  params?: unknown
): ActorBehavior<ActorMessage, ActorMessage> {
  const behavior = actorDescriptor.behavior;
  if (!behavior) {
    throw new Error(`Actor "${actorDescriptor.key}" does not declare behavior.`);
  }

  const resolved = typeof behavior === 'function' ? behavior(params) : behavior;
  // Accept an un-built behavior builder (e.g. defineBehavior().withMachine(m))
  // and build it under the hood so `.build()` stays optional. A factory may also
  // return a builder, so this runs after factory resolution.
  const built =
    resolved &&
    typeof resolved === 'object' &&
    'build' in resolved &&
    typeof (resolved as { build?: unknown }).build === 'function'
      ? (resolved as { build: () => unknown }).build()
      : resolved;
  if (
    !built ||
    typeof built !== 'object' ||
    !('onMessage' in built) ||
    typeof built.onMessage !== 'function'
  ) {
    throw new Error(`Actor "${actorDescriptor.key}" behavior did not resolve to ActorBehavior.`);
  }

  return built as ActorBehavior<ActorMessage, ActorMessage>;
}

export function getActorWebRequiredToolNames(actorDescriptor: ActorDescriptor): string[] {
  return (actorDescriptor.tools ?? []).map((toolReference) =>
    typeof toolReference === 'string' ? toolReference : toolReference.name
  );
}

export function validateActorWebRequiredTools(
  actorDescriptor: ActorDescriptor,
  tools: ActorToolRegistry | undefined
): void {
  const missingTools = getActorWebRequiredToolNames(actorDescriptor).filter(
    (toolName) => !tools || !Object.hasOwn(tools, toolName) || typeof tools[toolName] !== 'function'
  );
  if (missingTools.length > 0) {
    throw new Error(
      `Actor "${actorDescriptor.key}" requires unregistered tool${missingTools.length === 1 ? '' : 's'}: ${missingTools.join(', ')}.`
    );
  }
}

export function createActorWebNodeToolAccess<TTopology extends Topology<TopologyInput>>(
  topology: TTopology,
  nodeKey: keyof TTopology['nodes'] & string
): Record<string, string[]> {
  return Object.fromEntries(
    getOwnedActorWebActors(topology, nodeKey).map(([, actorDescriptor]) => [
      actorDescriptor.address,
      getActorWebRequiredToolNames(actorDescriptor),
    ])
  );
}

export function isParameterizedActorWebActor(actorDescriptor: ActorDescriptor): boolean {
  return typeof actorDescriptor.id === 'function';
}

async function spawnActorWebActorInstance(
  system: ActorSystem,
  actorKey: string,
  actorDescriptor: ActorDescriptor,
  actors: Map<string, ActorRef<unknown, ActorMessage>>,
  inFlightActors: Map<string, Promise<ActorRef<unknown, ActorMessage>>>,
  toolAccess: Record<string, string[]>,
  tools: ActorToolRegistry | undefined,
  params?: unknown
): Promise<ActorRef<unknown, ActorMessage>> {
  validateActorWebRequiredTools(actorDescriptor, tools);
  const address = actorDescriptor.resolveAddress(params as never);
  const cacheKey = isParameterizedActorWebActor(actorDescriptor)
    ? `${actorKey}:${parse(address).id}`
    : actorKey;
  const cached = actors.get(cacheKey);
  if (cached) {
    return cached;
  }

  const inFlight = inFlightActors.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const spawnPromise = (async (): Promise<ActorRef<unknown, ActorMessage>> => {
    const existing = await system.lookup(address);
    if (existing) {
      actors.set(cacheKey, existing);
      if (!isParameterizedActorWebActor(actorDescriptor)) {
        actors.set(actorKey, existing);
      }

      return existing;
    }

    toolAccess[address] = getActorWebRequiredToolNames(actorDescriptor);
    const actorRef = await system.spawn(materializeActorWebBehavior(actorDescriptor, params), {
      id: parse(address).id,
      supervision: actorDescriptor.supervision,
    });
    actors.set(cacheKey, actorRef);
    if (!isParameterizedActorWebActor(actorDescriptor)) {
      actors.set(actorKey, actorRef);
    }

    return actorRef;
  })();

  inFlightActors.set(cacheKey, spawnPromise);
  try {
    return await spawnPromise;
  } finally {
    inFlightActors.delete(cacheKey);
  }
}

export function createActorWebNodeActorHandles<TTopology extends Topology<TopologyInput>>(
  system: ActorSystem,
  topology: TTopology,
  nodeKey: keyof TTopology['nodes'] & string,
  actors: ActorWebNodeActorMap,
  toolAccess: Record<string, string[]>,
  tools?: ActorToolRegistry
): NodeActorHandles<TTopology> {
  const inFlightActors = new Map<string, Promise<ActorRef<unknown, ActorMessage>>>();
  return Object.fromEntries(
    Object.entries(topology.actors).map(([actorKey, actorDescriptor]) => {
      const ensureOwned = (): void => {
        if (actorDescriptor.node !== nodeKey) {
          throw new Error(`Actor-Web node "${nodeKey}" does not own actor "${actorKey}".`);
        }
      };

      return [
        actorKey,
        {
          get() {
            return actors.get(actorKey);
          },
          require() {
            const actorRef = actors.get(actorKey);
            if (!actorRef) {
              throw new Error(`Actor-Web node did not spawn actor "${actorKey}".`);
            }

            return actorRef;
          },
          async instance(params?: unknown) {
            ensureOwned();
            return spawnActorWebActorInstance(
              system,
              actorKey,
              actorDescriptor,
              actors,
              inFlightActors,
              toolAccess,
              tools,
              params
            );
          },
        },
      ];
    })
  ) as unknown as NodeActorHandles<TTopology>;
}

export async function spawnOwnedActorWebActors<TTopology extends Topology<TopologyInput>>(
  system: ActorSystem,
  topology: TTopology,
  nodeKey: keyof TTopology['nodes'] & string,
  actors: ActorWebNodeActorMap,
  tools?: ActorToolRegistry
): Promise<void> {
  for (const [actorKey, actorDescriptor] of getOwnedActorWebActors(topology, nodeKey)) {
    if (isParameterizedActorWebActor(actorDescriptor)) {
      continue;
    }

    validateActorWebRequiredTools(actorDescriptor, tools);
    const actorRef = await system.spawn(materializeActorWebBehavior(actorDescriptor), {
      id: actorDescriptor.resolveId(),
      supervision: actorDescriptor.supervision,
    });
    actors.set(actorKey, actorRef);
  }
}

export type ActorWebSubscriptionTeardown = () => Promise<void> | void;

function requireSubscriptionActorDescriptor<TTopology extends Topology<TopologyInput>>(
  topology: TTopology,
  actorKey: string,
  role: 'publisher' | 'subscriber'
): ActorDescriptor {
  const actorDescriptor = topology.actors[actorKey];
  if (!actorDescriptor) {
    throw new Error(
      `Topology subscription references unknown ${role} actor "${actorKey}". Declare the actor in the topology before subscribing it.`
    );
  }

  if (isParameterizedActorWebActor(actorDescriptor)) {
    throw new Error(
      `Topology subscription references parameterized ${role} actor "${actorKey}". Parameterized actors spawn on demand and cannot be wired declaratively; subscribe their instances imperatively via system.subscribe instead.`
    );
  }

  return actorDescriptor;
}

/**
 * Wire topology-declared subscriptions for one started node.
 *
 * Ownership policy per (from, to) pair:
 * - both actors owned by this node: wired through system.subscribe
 * - neither actor owned by this node: skipped — the owning node wires the pair
 *   when it starts
 * - pair spans nodes: the subscriber's node sends and replays the subscription
 *   intent when connected; the publisher's node forwards matching events.
 *   Cross-node edges require a configured transport.
 *
 * Returns teardown functions the host must run on stop (and on failed start)
 * so start/stop wiring stays paired.
 */
export async function wireOwnedActorWebSubscriptions<TTopology extends Topology<TopologyInput>>(
  system: ActorSystem,
  topology: TTopology,
  nodeKey: keyof TTopology['nodes'] & string,
  actors: ActorWebNodeActorMap
): Promise<ActorWebSubscriptionTeardown[]> {
  // Both delivery paths store one edge per actor pair. Merge filters before
  // installing an edge so a later declaration cannot replace an earlier one.
  const pairs = new Map<string, Map<string, Set<string> | null>>();
  for (const { from, to, events } of topology.subscriptions) {
    let subscribers = pairs.get(from);
    if (!subscribers) {
      subscribers = new Map();
      pairs.set(from, subscribers);
    }
    const subscriberKeys = typeof to === 'string' ? [to] : to;
    for (const toKey of subscriberKeys) {
      const merged = subscribers.get(toKey);
      if (merged === null) continue; // An unrestricted declaration dominates.
      if (!events?.length) {
        subscribers.set(toKey, null);
      } else if (merged) {
        for (const event of events) merged.add(event);
      } else {
        subscribers.set(toKey, new Set(events));
      }
    }
  }

  const teardowns: ActorWebSubscriptionTeardown[] = [];
  for (const [fromKey, subscribers] of pairs) {
    for (const [toKey, events] of subscribers) {
      const fromDescriptor = requireSubscriptionActorDescriptor(topology, fromKey, 'publisher');
      const toDescriptor = requireSubscriptionActorDescriptor(topology, toKey, 'subscriber');
      const ownsPublisher = fromDescriptor.node === nodeKey;
      const ownsSubscriber = toDescriptor.node === nodeKey;
      if (!ownsPublisher && !ownsSubscriber) {
        continue;
      }

      const filter = events ? { events: [...events] } : {};
      if (ownsPublisher !== ownsSubscriber) {
        // Cross-node pair: forward emitted events over the transport. The loud
        // failure is kept only for topologies with no transport configured.
        if (!system.isRemoteTransportConfigured()) {
          throw new Error(
            `Topology subscription "${fromKey}" -> "${toKey}" spans nodes "${String(fromDescriptor.node)}" and "${String(toDescriptor.node)}" but this node has no runtime transport configured. Cross-node subscription delivery requires a transport; configure one or co-locate the pair.`
          );
        }
        // Only the subscriber-owning node initiates the handshake; the
        // publisher-owning node is a no-op at start and waits for it.
        if (ownsSubscriber) {
          const teardown = await system.sendTopologySubscribe({
            publisherNode: fromDescriptor.nodeAddress,
            publisherPath: fromDescriptor.address,
            subscriberPath: toDescriptor.address,
            ...filter,
          });
          teardowns.push(teardown);
        }
        continue;
      }

      const publisher = actors.get(fromKey);
      const subscriber = actors.get(toKey);
      if (!publisher || !subscriber) {
        const missingKey = publisher ? toKey : fromKey;
        throw new Error(
          `Actor-Web node "${String(nodeKey)}" did not spawn actor "${missingKey}" required by topology subscription "${fromKey}" -> "${toKey}".`
        );
      }

      const teardown = await system.subscribe(publisher, {
        subscriber,
        ...filter,
      });
      teardowns.push(teardown);
    }
  }

  return teardowns;
}

/**
 * Resolve the topology supervisor() groups owned by a node into the runtime's
 * SupervisorGroupConfig shape: children become spawn paths in declaration
 * order.
 *
 * Parameterized children (id is a function) spawn on demand, so their
 * descriptor address is not a real spawn path: they are skipped with a
 * warning in `one-for-one` groups (each instance is still covered by its
 * per-actor policy), and rejected in widening/escalate groups because a
 * statically unknowable member silently changes the blast radius.
 */
export function resolveOwnedActorWebSupervisorGroups<TTopology extends Topology<TopologyInput>>(
  topology: TTopology,
  nodeKey: keyof TTopology['nodes'] & string
): SupervisorGroupConfig[] {
  const groups: SupervisorGroupConfig[] = [];

  for (const [supervisorKey, descriptor] of Object.entries(topology.supervisors ?? {})) {
    if (descriptor.node !== nodeKey) {
      continue;
    }

    const childPaths: string[] = [];
    for (const childKey of descriptor.children) {
      const childDescriptor = topology.actors[childKey];
      if (!childDescriptor) {
        continue;
      }
      if (isParameterizedActorWebActor(childDescriptor)) {
        if (descriptor.strategy === 'one-for-one') {
          log.warn(
            'Skipping parameterized supervisor child; per-actor policies still cover each instance',
            { supervisor: supervisorKey, child: childKey }
          );
          continue;
        }
        throw new Error(
          `Supervisor "${supervisorKey}" (${descriptor.strategy}) includes parameterized actor "${childKey}". Parameterized actors spawn on demand, so a ${descriptor.strategy} group cannot know its blast radius statically; move it out of the group or use one-for-one.`
        );
      }
      childPaths.push(childDescriptor.address);
    }

    groups.push({
      key: supervisorKey,
      strategy: descriptor.strategy,
      children: childPaths,
    });
  }

  return groups;
}
