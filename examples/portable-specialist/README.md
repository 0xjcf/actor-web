# Portable specialist

The gated-chain example validates a source quote before handing it to a
separate explanation step. If the first quote is rejected, the chain permits
one repair; it never starts the explanation with a rejected quote.

## Run the gated chain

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
