---
"@actor-web/runtime": minor
---

Actor refs, typed addresses, and command-capable sources infer `ask` replies from the actor's protocol. Declare replies with `ActorRequest` or infer them from keyed `onMessages` handlers. Replace caller-supplied `ask<Reply>(message)` type arguments with `ask(message)`; untyped protocols now return `unknown`.
