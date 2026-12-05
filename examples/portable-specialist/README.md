# Portable specialist

## Lesson 3: One scoped read

From the workspace root, run `pnpm examples` and open **Portable Specialist**
from the gallery or follow **Next** from Retail Analyst. Select a case, run the
review, then click a stage to inspect the Actor-Web event and related code.
The lesson uses a scripted provider and an in-memory source fixture. It does
not read your files, contact a model server, or require credentials.

- **Read, then cite:** the provider receives only the task and path.
  `createAgent({ grants, toolHandlers, … })` permits one `read_source` call
  and feeds the returned text back to the provider. Expect two provider
  calls, one tool dispatch, and an accepted citation.
- **Unassigned path:** the tool is granted, but the host's `validateInput`
  refuses that path (`PATH_DENIED`) before any handler runs.
- **Ungranted tool:** `list_sources` is registered but not granted or advertised.
  Actor-Web refuses the call (`TOOL_DENIED`) before any handler runs.
- **Quote without reading:** the candidate matches the fixture and passes the
  schema, but `handle.validateOutput()` rejects it because the current run
  never observed that read.

The browser replays a bounded diagnostic trace for this synthetic fixture.
The trace is separate from the local evidence receipts, which do not contain
the path, source, or citation. The terminal equivalent of **Read, then cite**
is `pnpm --filter @actor-web/example-portable-specialist demo`.

## Gated chain

The gated-chain example validates a source quote before handing it to a
separate explanation step. If the first quote is rejected, the chain permits
one repair; it never starts the explanation with a rejected quote.

### Run the gated chain

<!-- Gated-chain scripts from package.json and ../../package.json; provider flags from gated-chain-demo.ts. -->

From the workspace root, with dependencies installed and runtime and agent
packages built:

```sh
pnpm examples:gated-chain
pnpm examples:gated-chain:local
```

The default uses scripted fixtures. For local generation, point
`ACTOR_WEB_LOCAL_BASE_URL` at an already running loopback OpenAI-compatible
server (for example, `http://127.0.0.1:8000/v1`) and set
`ACTOR_WEB_LOCAL_MODEL` to the model ID in your shell. `--local` uses only Chat
Completions, without cloud credentials, redirects, or provider fallback.

Hosted generation remains available through `pnpm examples:gated-chain:live`.
The hosted command reads `OPENAI_API_KEY` and optionally `OPENAI_ANALYST_MODEL`
from the root `.env.local`. Only hosted mode accepts `--responses` and
`--reasoning-summary`. Use `--no-trace` with any mode to quiet the terminal trace.
