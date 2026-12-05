---
title: Installation
description: Install Actor-Web and pick the right entry point for your environment.
sidebar:
  order: 1
---

# Installation

## Choose your path

| Who owns the work? | Start here |
| --- | --- |
| **The application topology** (default) declares the actors and where they run. | Start a topology [from npm](/getting-started/topology-and-runtime#from-npm) or [from the checkout](/getting-started/topology-and-runtime#start-actors-from-a-topology). |
| **An existing host** starts a system and spawns actors as needed. | Start a system and keep the spawned ref: [npm quick start](/getting-started/your-first-actor#from-npm) or [checkout example](/getting-started/topology-and-runtime#start-actors-directly-with-system-spawn). |
| **An agent host** runs one bounded assignment with explicit tool grants. | Optional, **checkout only**: [run a hosted agent](/guides/hosted-agent) with `createAgent` and `agent.run()`. |

The first two paths use the same actor behaviors. A gateway client consumes
a topology, `serveNode` deploys one node, and a custom runner changes an
agent's execution backend. None is a separate application model.

In a checkout, the default path needs just `defineBehavior` and `startRuntime`
from the runtime, and `actor`, `defineTopology`, and `node` from `/topology`.
See [primary application imports](/api/#primary-application-imports) before
adding supervision, tools, or a model provider.

## Install from npm

Start with the published runtime. The npm examples in Getting Started are
pinned to `0.3.0`.

```bash
pnpm add @actor-web/runtime@0.3.0
# optional: state-machine test helpers
pnpm add -D @actor-web/testing@0.3.0
```

Follow [Your first actor — From npm](/getting-started/your-first-actor#from-npm)
and [Topology & local runtime — From npm](/getting-started/topology-and-runtime#from-npm).
The published runtime uses `.onMessage(handler)` and `defineActorWebTopology`.
It does not have the checkout's `.on({ ... })` command table or `defineTopology`
export.

## Build from a checkout

To try the newer APIs and repository examples, run these commands from the
Actor-Web repository root:

```bash
pnpm install
pnpm build
```

Follow the sections labeled **From a checkout** in Getting Started. The
Concepts, Guides, and API Reference show the checkout API unless noted
otherwise. Use the [API entry-point map](/api/) to choose imports and check
release availability.

## Runtime requirements

The published runtime supports Node.js 18+ and modern browsers. The repository
workspace requires Node.js 22+. In the checkout, import core factories from
`@actor-web/runtime` on every platform. Use `/browser` for gateway clients or
to start a browser/worker node, and keep `/node` out of browser bundles. Keep
messages and events JSON-serializable across worker or network boundaries.
