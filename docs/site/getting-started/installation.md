---
title: Installation
description: Install Actor-Web and pick the right entry point for your environment.
sidebar:
  order: 1
---

# Installation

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
workspace requires Node.js 20+. For browser bundles, use the browser entry point
instead of Node-only adapters. Keep messages and events JSON-serializable when
they cross a worker or network boundary.
