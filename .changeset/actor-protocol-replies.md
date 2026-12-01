---
"@actor-web/runtime": minor
---

Actor refs, typed addresses, and command-capable sources infer `ask` replies from the actor's protocol. Declare replies with `ActorRequest` or infer them from keyed `on` handlers. Replace caller-supplied `ask<Reply>(message)` type arguments with `ask(message)`; untyped protocols now return `unknown`.

Breaking handler change: `defineBehavior` message handlers receive `{ message, context }`, not an actor instance or an outbound `ask` callback. For I/O, opt in with `.withTools<TRegistry>()` or a tool-enabled topology factory; the host still provides and grants the tools. Host-side `ref.ask` and handler `{ reply }` are unchanged. Rename preview `.onMessages(table)` calls to `.on(table)`.

If you author an `ActorBehavior` object directly, its message callback has the same plain arguments and its lifecycle hooks take no arguments. Drive machine-backed behaviors through a spawned ref. For a typed toolbox, let `execute(name, input)` infer the result rather than passing result and input type arguments.
