---
"@actor-web/runtime": patch
"@actor-web/cli": patch
"@actor-web/lattice": patch
---

Use `runtime.actors.<key>` for local application messages and sources. Fixed actors have `send` and `ask`; actor families select a concrete actor with `.instance(params)`. The top-level `runtime.<key>` shorthand, `.actor()` full-ref alias, and `requireActor(key)` / `getActor(key)` methods on local runtimes and node hosts are deprecated but remain compatible. Node adapters that need a fixed actor's full ref use `node.actors.<key>.require()` (or `.get()` for optional access). Topology actor keys no longer overwrite runtime members such as `actors` and `stop`.
