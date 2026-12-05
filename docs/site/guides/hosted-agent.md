---
title: Run a hosted agent assignment
description: Run a bounded model assignment with the Actor-Web agent runner and a scripted provider.
---

# Run a hosted agent assignment

This guide uses the **checkout API**. [Build from a checkout](/getting-started/installation#build-from-a-checkout)
before running it. Published `@actor-web/agent@0.2.2` does not export
`createAgent`; see the [npm install and API notes](https://github.com/0xjcf/actor-web/tree/HEAD/packages/actor-agent#install-from-npm)
if you are using that release.

Use `startRuntime()` for actors that own application state. Use `createAgent()`
for one bounded model assignment, such as reviewing a proposed change. The host
owns the provider, grants, limits, and acceptance of the result.
Import the hosted factory from `@actor-web/agent`, not `/runner` or `/portable`.
The example supplies a provider directly; for a compatible model endpoint,
the other [primary agent import](/api/#primary-application-imports) is
`createLlmProvider({ endpoint, model })`. Neither path changes how you run the assignment.

## Run one assignment offline

This provider returns a fixed response, so the example needs no credentials,
model server, or network connection. No application tools are requested or
granted. In a checkout, save it as `docs/site/review.mts` and run
`node docs/site/review.mts` from the repository root with Node.js 22.18 or later.

```ts twoslash
import { createAgent, type ActorAgentLlmProvider } from '@actor-web/agent';

const provider: ActorAgentLlmProvider = () => ({
  ok: true,
  value: {
    message: { role: 'assistant', content: 'Update callers when renaming a command.' },
  },
});

const reviewer = createAgent({
  spec: {
    purpose: 'review',
    systemPrompt: 'Review the proposed change in a single sentence.',
    tools: [],
    parse(raw: string, _task: { change: string }) {
      const summary = raw.trim();
      if (!summary || summary.includes('\n')) {
        throw new Error('Expected a one-line review.');
      }
      return { summary };
    },
  },
  provider,
  grants: [],
  limits: {
    runTimeoutMs: 5_000,
    askTimeoutMs: 4_000,
    providerTimeoutMs: 3_000,
    toolTimeoutMs: 1_000,
    maxToolCallsPerBatch: 1,
    maxModelTurns: 1,
    maxToolAttempts: 0,
    maxPayloadBytes: 65_536,
  },
});

const review = await reviewer.run({
  change: 'Rename SUBMIT_ORDER to PLACE_ORDER.',
  signal: new AbortController().signal,
});
console.log(review.summary); // Update callers when renaming a command.
```

Construction starts no actor. Each admitted assignment starts a fresh
in-process session. `run()` invokes the bound parser and returns its typed
output; a successful provider response alone does not validate the candidate
or accept it on the application's behalf.

To inspect the raw result before validation, use `agent.start(task, { signal })`
and await `handle.result`. `handle.readTrace()` returns a snapshot when
tracing is enabled. Call `handle.validateOutput()` to run the bound parser. Use
`handle.waitForSettlement(timeoutMs)` when the caller needs to observe local
cleanup; an aborted caller promise does not establish remote termination.

When adding a tool, declare it in `spec.tools`, supply its implementation in
`toolHandlers`, and grant its name in `grants`. The runner supplies its own
private `llm` tool; do not declare or grant it as an application tool. For live
providers and additional options, see the
[`@actor-web/agent` README](https://github.com/0xjcf/actor-web/tree/HEAD/packages/actor-agent)
and the [examples gallery](/guides/examples-gallery).
