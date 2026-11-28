# Durable support approval capstone

A support rep asks whether a customer can get an expedited shipping fee back. The host authenticates a fixture session, checks store-scoped policy evidence, and may open a refund review. A separate approver records a durable decision. Only then can the host submit one simulated refund through an idempotent adapter.

The recommendation is not approval. Approval is not a refund. A timeout is not a failure.

<!-- package name from examples/support-capstone/package.json -->

`@actor-web/example-support-capstone`

## Run the demo

From the workspace root, after `pnpm install`:

<!-- CLI flags accepted by runCapstone in examples/support-capstone/demo.ts -->

```sh
pnpm exec tsc -p examples/support-capstone
node examples/support-capstone/dist/demo.js
node examples/support-capstone/dist/demo.js --faults
```

No flag runs one approved simulated refund. `--faults` is the offline fault-injection walkthrough. Neither command uses credentials, a model, or the network.

From the workspace root:

```sh
pnpm examples:support-capstone
pnpm examples:support-capstone:faults
```

## Fault walkthrough

<!-- fault modes from examples/support-capstone/refund-adapter.ts -->

| Scenario | Fault mode | What must hold |
| --- | --- | --- |
| Restart after approval | `none` | The approved review reloads before any write. Dispatch then submits once. |
| Lost receipt | `lost-receipt` | Lookup stays unknown. A repeat or restart does not submit again. |
| Repeated request | `none` | The same ticket reuses one review and one write. |
| Denied approval | `none` | Decline is durable. The adapter is not claimed. |
| Provider degradation | `provider-degraded` | The provider returns an expected failure and no write. |
| Timeout reconcile | `timeout-after-write` | Timeout stays unknown until lookup finds the original receipt. |

<!-- refund guarantee from examples/support-capstone/outcome.ts -->

A dispatch timeout stays unknown until lookup. Reconcile the existing attempt; do not assume failure or issue another write. This is not exactly-once execution.

## What the example enforces

1. Fixture ingress reads the principal from the authorization header. Role, store, amount, and dispatch fields in the body are ignored. These sessions simulate verified claims; this is not a production identity provider.
2. Policy review uses the Support Policy Retrieval gates: store, audience, and effective date are applied before a citation can be accepted. Expedited shipping and a missed promise are separate business checks. The question cannot set eligibility, the route, or the fee.
3. A recommended review opens a pending approval. Only a store-scoped `refund-approver` can approve or decline that review id, and a final decision is not overwritten.
4. Approval and outcome are different records. Dispatch does not rewrite the approval. The outcome does not store the approver.
5. The host-owned adapter claims one attempt per approval. Lookup and a degraded probe do not submit. A claim without a readable receipt stays unknown.
6. Operator output is a projection. Traces are metadata only: no question, session token, policy excerpt, or raw provider body.

Run the focused tests with:

```sh
pnpm exec vitest run --config examples/vitest.config.ts examples/support-capstone/
```

This is not a payment integration, an external deployment, or a claim of general exactly-once execution. A claim without a receipt is ambiguous; the host does not retry the write.
