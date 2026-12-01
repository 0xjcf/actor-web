---
"@actor-web/agent": minor
---

Add the browser-safe `@actor-web/agent/runner` entry. `createAgent({ spec, ...options })` constructs a typed agent and its trusted runner in one call. `createAgentRunner` implements the portable `AgentRunner` contract with a fresh in-process actor session and explicit per-assignment budgets, exposing lower-level settlement and evidence handles. Preview consumers of `createActorRuntime` should switch to this entry, rename `AgentDefinition` to `AgentSpec` and the runner option `definition` to `spec`, and handle `SPEC_MISMATCH` in place of `DEFINITION_MISMATCH`. Other machine-readable error codes are unchanged.

Hosted `createAgent` accepts implementations as optional `toolHandlers`, not top-level `tools`. The `spec.tools` declarations, explicit `grants`, and lower-level `createAgentRunner` options are unchanged.

Hosted `start` handles expose typed, no-argument `validateOutput()` using the bound spec and assignment, with or without local evidence. `run()` uses the same validation path; raw `result` stays separate and explicit custom validators still work. `structured()` rejections include the failed check's ID and code even when tracing is off.

Prefer `ModelToolDefinition` and `createLlmToolRegistry` for provider-facing tool metadata and typed LLM registration. The published names `ActorAgentToolDefinition` and `createActorAgentToolRegistry` remain available.

Use the new `@actor-web/agent/terminal` entry to format individual trace events or stream them through `trace.onEvent`. Terminal reporting is opt-in and independent of capture profiles and JSONL export.
