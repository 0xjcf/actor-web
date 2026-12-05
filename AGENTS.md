# Actor-Web

Actor-Web is the actor runtime. FAS is retired and is not part of this project.

## Work queue

Use the operator workflow in the sibling `agent-starter` repository. Its
planning index is `docs/work-queue.md`; Actor-Web does not own the board.

- Columns are Idle, Plan, Build, Test, Review, Shipped, and Errored.
- The board actor moves a ticket. An agent does not choose the next stage.
- Planner, builder, tester, and reviewer each have one purpose, a sealed system prompt, one task prompt, and an explicit tool grant.
- A ticket stays idle until every ticket in `dependsOn` is shipped.
- The current Board Ignite console is a workspace fixture, not the retired
  operator UI. Run `pnpm board:dev` in `agent-starter` or `pnpm examples:queue-board`
  here, then open `http://127.0.0.1:5174/`. See `workflows/console/README.md` in
  `agent-starter` for its limits. The fixture does not create or advance live tickets.

## Code boundaries

- Start checkout examples with the [primary application imports](docs/application-api.json).
  Author commands with `defineBehavior().on({ ... })`; import all placements
  (`defineTopology`, `actor`, `node`, `tool`, `supervisor`) from `@actor-web/runtime/topology`.
  Use `startRuntime` by default, `createActorSystem` only for host-owned spawning.
  Import these core factories from `@actor-web/runtime` even in browser or
  worker code. Use the [entry-point map](docs/site/api/index.md#entry-points)
  for adapters, rather than broad barrels or private package files.
  Use root `createAgent` and `agent.run()` for a bounded assignment. Keep host,
  test, and adapter imports in examples that actually teach those capabilities.

- Domain and behavior decisions stay free of network, filesystem, and provider SDKs.
- Adapters return facts. Expected failures stay data.
- Effects and tool calls go through the runtime toolbox or an explicit port.
- One agent session does one purpose, then stops.
- For local topology applications, use `runtime.actors`: message fixed actors
  directly and select an on-demand actor with `.instance(params)`. Do not use
  deprecated actor accessors. Node adapters that need a full ref use the
  owning node's `actors` map. Hand read-only UI a `readModel()` instead.

## Verification

- `pnpm --filter @actor-web/runtime test` for runtime changes.
- Board Ignite browser checks live in agent-starter:
  `pnpm --dir ../agent-starter/workflows/console test`.
- `pnpm typecheck` and `pnpm architecture:check` before handing off a runtime change.
- `pnpm test:examples` for example changes.

Do not add a `.fas/` directory, `.fas-config.json`, or a FAS task tracker back into this repo.
