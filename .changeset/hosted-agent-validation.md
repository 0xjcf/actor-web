---
"@actor-web/agent": minor
---

Hosted `createAgent` accepts tool implementations as `toolHandlers` instead of top-level `tools`. Tool declarations on `spec.tools`, grants, and lower-level `createAgentRunner` options are unchanged.

Import hosted `createAgent` from `@actor-web/agent`. To bind a spec to an existing custom runner, use `bindAgentSpec` from `@actor-web/agent/portable`. The old entry points retain deprecated `createAgent` aliases for migration.

Start a hosted assignment with `agent.start(task, options)` and call `handle.validateOutput()` to validate with its bound spec. `run()` uses the same validation path; raw `result` and explicit custom validators remain available. `structured()` failures identify the failed check and its code even without tracing.
