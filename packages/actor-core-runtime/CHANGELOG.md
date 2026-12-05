# @actor-web/runtime

## 0.5.0

### Minor Changes

- Actor refs, typed addresses, and command-capable sources infer `ask` replies from the actor's protocol. Declare replies with `ActorRequest` or infer them from keyed `on` handlers. Replace caller-supplied `ask<Reply>(message)` type arguments with `ask(message)`; untyped protocols now return `unknown`.

  Breaking handler change: `defineBehavior` message handlers receive `{ message, context }`, not an actor instance or an outbound `ask` callback. For I/O, opt in with `.withTools<TRegistry>()` or a tool-enabled topology factory; the host still provides and grants the tools. Host-side `ref.ask` and handler `{ reply }` are unchanged. Rename preview `.onMessages(table)` calls to `.on(table)`.

  If you author an `ActorBehavior` object directly, its message callback has the same plain arguments and its lifecycle hooks take no arguments. Drive machine-backed behaviors through a spawned ref. For a typed toolbox, let `execute(name, input)` infer the result rather than passing result and input type arguments.

- b9f60d2: Breaking public API reduction for the 0.x packages. Import core actor factories
  from `@actor-web/runtime` (including in browsers) and topology declarations
  from `@actor-web/runtime/topology`. Use `/transport` for routing and transport
  adapters, `/execution` for admission, receipts and checkpoints, `/source` for
  ref-backed sources, `/browser` for gateway clients, and `/node` for server hosts.
  Concrete actor classes, registry internals, and test fixtures are no longer
  exported. Replace `system.spawnEventCollector()` with `collectActorEvents`
  from `@actor-web/testing` on an actor read model.

  Use `createAgent` from `@actor-web/agent`, `createAgentRunner` from `/runner`,
  `bindAgentSpec` from `/portable`, and `createAgentLoopBehavior` and
  `createLlmToolRegistry` from `/loop`. The CLI no longer exports its loader,
  parser or package metadata internals; Lattice no longer exports metadata symbols
  or its serialization helper. See the **Migrating existing imports** section of
  the API reference for replacements. No wire protocol changes are required.

### Patch Changes

- Require patched `ws` (8.23.1 or later in 8.x) and `uuid` (11.1.1 or later in 11.x).
- a51244e: Use `runtime.actors.<key>` for local application messages and sources. Fixed actors have `send` and `ask`; actor families select a concrete actor with `.instance(params)`. The top-level `runtime.<key>` shorthand, `.actor()` full-ref alias, and `requireActor(key)` / `getActor(key)` methods on local runtimes and node hosts are deprecated but remain compatible. Node adapters that need a fixed actor's full ref use `node.actors.<key>.require()` (or `.get()` for optional access). Topology actor keys no longer overwrite runtime members such as `actors` and `stop`.
- f06ba57: Prevent queued messages and late mailbox processing from affecting stopped or replacement actors.

## 0.4.0

### Minor Changes

- Prefer `defineTopology`, `startNode`, `serveHttp`, `createClient`, `createReadModelClient`, `createGatewaySource`, `createGatewayCommandSource`, `createGatewayReadModelSource`, `createGatewayTraceSource`, and `createSourceHandle` on their existing entry points. Related types have shorter names, including `Topology`, `StartedNode`, and `ActorMessageOf<T>`. Prior names remain available as deprecated aliases.
- Declare a command and its reply with `ActorRequest<Message, Reply>`, extract the reply with `ReplyOf<Message>`, and call `ask(ref, command)` from the root or browser entry to infer the reply. This adds no wire fields or runtime validation; `ref.ask()` is unchanged.

- Import the flat XState v5 JSON validator from `@actor-web/runtime/definition` to check a definition against explicit size, depth, state and transition limits and a supplied action/guard manifest. Validation does not execute a machine, authorize effects or verify binding implementations. The existing `@actor-web/runtime/source` entry remains available.

  Use `ask` on actor dependencies to request a reply from an actor reference or address. In browser hosts, the request runs inside the caller's open turn so the target can reply.

### Patch Changes

- 54e673f: Cancel the fallback correlation timer when a local actor ask reaches its deadline, so it no longer keeps the process alive after the request settles.
- Deprecate `createActor`, which returns its behavior argument unchanged. Pass the behavior directly or use `defineBehavior` to author one; use `system.spawn` to start an actor.

## 0.3.0

### Minor Changes

- f91b528: # Neutral source entrypoint

  Expose existing source contracts and factories through `@actor-web/runtime/source`
  without importing the browser or Node host entrypoints. Source observation cleanup
  does not transfer caller-owned actor or backing-runtime shutdown authority.
  Existing root, browser, topology, Node and event-sourcing imports are unchanged.

## 0.2.1

### Patch Changes

- 1a38459: Expose per-peer directory readiness through `ClusterState`, including syncing,
  ready, and degraded states that remain separate from transport membership.
- c1e98a8: Harden fallback async context reentry, remote directory readiness, local startup ordering, and BroadcastChannel transport activation.
- c79f2dc: Clear pure XState correlation request timeout actors when a request resolves or errors so completed asks do not keep scheduler timers alive.

## 0.2.0

### Minor Changes

- 3abee61: Make actor addresses opaque and mint them through one canonical factory.

  - `ActorAddress.type: string` is now `kind: 'actor' | 'callback'`.
  - Actor address paths drop the redundant `/actor/` segment: an actor is now `actor://<node>/<id>` (callback addresses keep `actor://<node>/callback/<id>`).
  - All actor addresses are minted through a single pure factory `createActorAddress(id, node?, kind?)` with one canonical local-node normalization — `node` is always set and `'local'` is the canonical marker. `createLocalActorAddress(id)` and `createRemoteActorAddress(id, node)` drop their former `type` parameter.

  **Breaking:** the exported `ActorAddress` / `ActorWebActorAddress` types, the `createActorAddress` signature, and the actor address path format have changed. All nodes in a cluster must upgrade together — the actor address wire format is not interoperable across this change (callback addresses are unaffected).

- 9121c1a: Collapse `ActorAddress` to an opaque, branded path string.

  - `ActorAddress` is now a branded `string` (the path IS the address) minted only by `Address.from(input: string | { id; kind?; node? })`. Hand-built or LLM-built object literals can no longer masquerade as an address — the path-vs-fields drift class is eliminated at the type level. Structured reads go through `parse(address): { id, kind, node }`; hot routing keeps the `.includes('/callback/')` fast path and `parseActorPath` stays the wire/ingress parser.
  - `ActorWebActorAddress` (the topology DSL's public address type) collapses onto the same branded string (`export type ActorWebActorAddress = ActorAddress`); the topology DSL and example address literals are minted through `Address.from`.
  - Directory listing moves from `listByType(type: string)` to a typed `find(query: AddressQuery)` specification (`{ id?, kind?, node? }`), matched by the pure `matchesAddressQuery`.
  - The guardian is reconciled onto the uniform sentinel `actor://local/guardian` (wire path moved from the non-uniform `/system/guardian`), and the `guardian` id is reserved by the address factory so no user actor can claim it.

  **Breaking:** the exported `ActorAddress` / `ActorWebActorAddress` types are now branded strings (read `address` directly instead of `address.path`; use `parse(address)` for `id`/`kind`/`node`); `directory.listByType(...)` is replaced by `directory.find(query)`; and the guardian wire path changed to `actor://local/guardian`. All nodes in a cluster must upgrade together.

- 774d077: Prepare the 0.2.0 release line across the public package surface.

  - First-publish `@actor-web/agent` with the standard runtime-hosted LLM loop,
    typed `llm` tool adapter, and errors-as-data agent event contract.
  - First-publish `@actor-web/lattice` with artifact coordination,
    dependency-based activation, runtime wiring, timeout re-emission, and journal
    replay seams.
  - Ship the runtime changes accumulated since 0.1.0, including bounded restart
    behavior that now permanently stops crash-looping actors after their declared
    restart budget, branded string actor addresses, API-honesty removals for
    unsupported delivery modes, and the backpressured runtime transport stream
    host.
  - Keep `@actor-web/testing` in the fixed runtime/testing release group.

  Breaking runtime notes:

  - Consumers relying on the previous unbounded restart bug must now handle
    permanent actor stops after the default budget of 3 restarts per 30 seconds
    or the actor's declared supervision policy.
  - `SendInstruction` no longer exposes unsupported retry or guaranteed delivery
    modes.
  - `SpawnOptions` is narrowed to the supported actor id and supervision options.
    Application-level acknowledgement protocols remain the path for stronger
    delivery guarantees than at-most-once `send`.

- 4af688c: Remove the vestigial standalone `Supervisor`, `BackoffSupervisor`, and `SupervisorTree` classes and their public exports (`Supervisor`, `BackoffSupervisor`, `BackoffStrategy`, `SupervisorOptions`, `BackoffSupervisorOptions`).

  These were dead code: never wired into the runtime (their `handleFailure` call was commented out and nothing instantiated them), and their `restartActor` stopped actors without ever restarting them. The supported supervision path is unchanged — `system.spawn(behavior, { supervision: { strategy, maxRestarts, withinMs } })`, backed by `ActorSystemImpl`, which restarts correctly and is covered by `supervision-policy.test.ts`.

  BREAKING: if you imported `Supervisor` / `BackoffSupervisor` (or their option types) directly, switch to `system.spawn(..., { supervision })`.

## 0.1.0

Initial public release of the Actor-Web runtime.

- Behavior authoring via `defineBehavior` (machine-as-behavior, FSM, or
  `onMessage`); `.build()` is optional.
- Topology + runtime entry points: `defineActorWebTopology`, `startRuntime`,
  `serveNode`.
- Neutral source API (`actor-source`) and neutral cross-node projection
  contract — the runtime depends on no application or UI library.
- Dual ESM + CJS build.
