---
title: Tools
description: Declared effects, the functional core / imperative shell boundary, and per-actor allowlists.
---

# Tools

Ordinary behavior handlers use only the message and current context. When an actor
needs I/O, the host can provide a **tool**: a named function for an operation such
as running checks or reading a database. This keeps domain decisions independent
of the implementation. An actor doesn't need an agent loop to call a tool.

## Using a tool

A standalone behavior opts in to a typed `tools` parameter:

```ts
type Verification = {
  'verification.run': (input: { revision: string }) => Promise<{ passed: boolean }>;
};

const verifier = defineBehavior<{ type: 'VERIFY'; revision: string }>()
  .withTools<Verification>()
  .on({
    VERIFY: async ({ message, tools }) => ({
      reply: await tools.execute('verification.run', { revision: message.revision }),
    }),
  });
```

The toolbox exposes `has(name)`, `list()`, and
`execute(name, input, options?)`. Opt-in is not a grant. Calling a tool the actor wasn't granted is an
error, not a silent no-op.

## Timeouts and cancellation

Use `timeoutMs` when a tool can wait on an external system:

```ts
.onMessage(async ({ message, tools }) => {
  try {
    const result = await tools.execute(
      'verification.run',
      {
        revision: message.revision,
      },
      { timeoutMs: 30_000 }
    );
    return { reply: { result } };
  } catch (error) {
    if ((error as { code?: string }).code === 'ACTOR_TOOL_TIMEOUT') {
      return { reply: { ok: false, reason: 'verification timed out' } };
    }
    throw error;
  }
});
```

Toolboxes may also be created with `defaultTimeoutMs` so actors inherit a
deadline unless a call provides its own `timeoutMs`.

Each execution receives a fresh `AbortSignal` on the tool context. Tool adapters
should pass that signal to cancellable APIs such as `fetch`, process runners, or
model clients:

```ts
const tools = {
  'verification.run': async ({ revision }, { signal }) => {
    return checkRevision(revision, { signal });
  },
};
```

When the deadline expires, `tools.execute` aborts the signal and rejects with an
`ActorToolTimeoutError` whose `code` is `ACTOR_TOOL_TIMEOUT`. Treat that timeout
as data at the actor boundary, then decide whether to retry, block, or continue.

## Declaring tools

Tools are declared on the topology and granted to actors via an allowlist:

```ts
defineTopology({
  nodes: { local: node('local') },
  tools: [tool('verification.run')],
  actors: {
    verifier: actor({
      id: 'verifier',
      node: 'local',
      behavior: verifier,
      tools: ['verification.run'],
    }),
  },
});
```

Each actor sees only its granted tools — least privilege by construction.

## Functional core / imperative shell

| Layer | Responsibility |
| --- | --- |
| Functional core | Pure decisions from `message` + `context`. No I/O, no clock. |
| Imperative shell | Coordination, lifecycle, wiring. |
| Adapters (tools) | The actual I/O. Return **facts**, don't throw expected errors. |

Test pure decisions with a message and context alone. For an effectful actor,
supply a test adapter at the runtime boundary; no global network mock is needed.
