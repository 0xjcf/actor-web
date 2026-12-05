---
"@actor-web/runtime": patch
"@actor-web/cli": patch
---

Import `actor`, `defineTopology`, `node`, `supervisor`, and `tool` from
`@actor-web/runtime/topology`. The runtime root's existing topology re-exports
remain compatible but are marked deprecated. CLI examples now use the canonical
entry point. No package exports or runtime behavior were removed.
