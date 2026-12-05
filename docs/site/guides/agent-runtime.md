---
title: Headless agent runtime
description: Drive an Ignite + Actor-Web workflow without mounting a custom element.
---

# Headless agent runtime

For a progression from a single model call to tool grants, retrieval, and
evaluation, see the [examples gallery](/guides/examples-gallery). This guide
focuses on driving an Ignite host without mounting a UI.

With Ignite `3.0.0-beta.19`, `igniteCore(...)` from `ignite-element/actor-web`
can drive a supplied Actor-Web source in **bare Node**, without `document`, a
custom element, or a DOM shim. Use Node.js 22+ for the checkout. Happy DOM is
still used for browser-like tests that render actual examples, not for
headless execution.

For Actor-Web, that means the actor remains the owner of topology, lifecycle,
messages, and emitted facts. Ignite consumes one Actor-Web source, projects a
view, exposes named commands, and returns a runtime an agent can execute.

## Build one contract

```ts
import { igniteCore } from 'ignite-element/actor-web';

const checkoutSource = checkoutTopology.actors.checkout.source({ gateway: { url } });
const checkoutRuntime = igniteCore({
  source: checkoutSource,
  states: ({ context, transport }) => ({
    orderId: context?.orderId,
    status: context?.status ?? 'pending',
    connected: transport.state === 'connected',
  }),
  commands: ({ source: actor }) => ({
    submit: (orderId: string) => actor.send({ type: 'SUBMIT_ORDER', orderId }),
    requestReview: (orderId: string) =>
      checkoutSource.ask({ type: 'REQUEST_REVIEW', orderId }),
  }),
});
```

The source can be local (`runtime.actors.checkout.source()`) or gateway-backed
as above. Ignite borrows the handle; the application still owns it.

## Drive it without mounting a custom element

Start watching before triggering the command. In this example the actor emits
`ORDER_SUBMITTED`, and the UI projection advances independently:

```ts
const eventSub = checkoutRuntime.on('ORDER_SUBMITTED', ({ orderId }) => {
  console.log(orderId);
});

const stateSub = checkoutRuntime.watch(({ status }) => {
  console.log(status);
});

await checkoutRuntime.execute({ command: 'submit', input: 'order-1001' });
console.log(checkoutRuntime.get('states').status);
```

`execute({ command, input })` returns the result of the declared command
(omit `input` for a no-argument command). Here `submit` returns no business
result: awaiting `send` does not wait for actor processing or for the gateway
projection to update. `get('states')` reads the current projection, `watch(...)`
observes projected state, and `on(...)` receives the actor's event object, not
a DOM event with `detail`. For a business reply, return `ask(...)` from the
typed Actor-Web handle, as `requestReview` does. The actor protocol must define
a reply for that message. Observe projections separately.

After observing the outcome you need, unsubscribe, then dispose the headless
runtime. Close the borrowed source separately if you own it and nothing else
uses it:

```ts
eventSub.unsubscribe();
stateSub.unsubscribe();
checkoutRuntime.dispose();
checkoutSource.close();
```

In application code, use `finally` for teardown. A
[bare-Node regression](https://github.com/0xjcf/actor-web/blob/HEAD/examples/ignite-headless-host/ignite-headless-node.test.ts)
checks a real local actor, including state, events, and source ownership.

## Register a DOM element from the same definition

In a browser entry point, configure the same definition with a live source and
register it as a custom element:

```tsx
/** @jsxImportSource ignite-element/jsx */
import '@ignite-element/renderer/jsx';

checkoutRuntime('checkout-panel', ({ orderId, status, submit }) => (
  <button disabled={!orderId} onClick={() => orderId && submit(orderId)}>
    {status === 'submitted' ? 'Submitted' : 'Submit'}
  </button>
));
```

The same projection and command bindings serve both callers. Use
`ignite-element/actor-web/web` instead when a custom element should create
and own a fresh source on each mount; that entry point requires a web host
and does not support bare-Node execution.

## Use Actor-Web directly in bare Node

Use `.commands()` for a gateway client that only sends commands, or `.source()`
if it also consumes snapshots or emitted events. Neither needs Ignite or a DOM.
This example uses Node 22's built-in `WebSocket`; in an environment without one,
pass a `createSocket` adapter:

```ts
const checkout = checkoutTopology.actors.checkout.commands({ gateway: { url } });
try {
  await checkout.send({ type: 'SUBMIT_ORDER', orderId: 'order-1001' });
} finally {
  checkout.close();
}
```

## Boundary rules

- Actor-Web owns actor topology, runtime lifecycle, source handles, and command
  transport.
- Ignite owns projection, command binding, headless execution, and DOM
  registration.
- Use `actor.send(...)` for fire-and-forget actor messages and `actor.ask(...)`
  only when the source supports request/reply.
- Keep domain protocol types at the actor boundary; UI and agent code should
  consume view state and named commands.
