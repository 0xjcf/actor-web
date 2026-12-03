# Board Ignite slice tracker

This local index shows which Board Ignite work belongs to Actor-Web and which
belongs to agent-starter. The detailed tracker records the current dispositions,
accepted scope and evidence on their original subjects.
[Current status](../agent-starter/workflows/console/slice-tracker.md#current-status) ·
[Evidence and receipts](../agent-starter/workflows/console/slice-tracker.md#trace-and-receipt-entry-points)

## Dependency order and repository ownership

The [agent-starter tracker](../agent-starter/workflows/console/slice-tracker.md#dependency-order-and-repository-ownership) shows the same slices from the adjacent checkout.
Bold owner cells identify work owned by this repository. Prerequisites give
the order within and across lanes. Group rows summarize their member proofs.
New work needs its own accepted scope and authorization.

The deterministic delivery priority is Q01, then K01 through S01–S04 and F01.
Queue UI, ticket work, management and composer work follow their own listed
prerequisites. F01 starts with a supplied eligible ticket and team. C06 ends
at the management handoff. K02 covers the actual Lead's kickoff.

### Historical baseline and first Queue fixture

| ID | Scope | Owner | Prerequisites |
| --- | --- | --- | --- |
| `IGN-B01` | Historical browse, open and return fixture | agent-starter | None |
| `IGN-B02` | Historical Neon styling milestone | agent-starter | `IGN-B01` |
| `IGN-B03` | Historical default route and compatible console route | agent-starter | `IGN-B01` |
| `IGN-D00` | Historical rendering audit (documentation) | agent-starter | `IGN-B01`, `IGN-B03` |
| `IGN-Q01` | Read-only, single-panel headless Queue fixture | agent-starter | `IGN-D00` and accepted Q01 scope (D1–D3) |

### One-team scripted fixture

| ID | Scope | Owner | Prerequisites |
| --- | --- | --- | --- |
| `K01-HOST-01` | [XState host repair candidate](#k01-host-01-candidate-handoff); still blocks scripted kickoff | **Actor-Web** | Fresh Independent Test and separate Review of `2e1ef0b3` |
| `IGN-K01` | Scripted Lead kickoff through one Plan admission | agent-starter | `IGN-Q01`, qualified isolated host entry for `K01-HOST-01`, exact human confirmation and one supplied workspace, configured team and eligible ticket |
| `IGN-A01` | Scripted specialist adapter group | agent-starter | `IGN-K01` and the same one-team fixture. Members are `IGN-S01`–`IGN-S04`. |
| `IGN-S01` | Scripted Tech Lead in Plan | agent-starter | `IGN-K01` and four distinct named specialist fixtures in the same team |
| `IGN-S02` | Scripted Software Engineer in Build | agent-starter | `IGN-S01` |
| `IGN-S03` | Scripted Quality Engineer in Test | agent-starter | `IGN-S02` |
| `IGN-S04` | Scripted Peer Reviewer in Review | agent-starter | `IGN-S03` |
| `IGN-F01` | Integrated one-team scripted fixture gate | agent-starter | `IGN-K01`, completed `IGN-A01` (`IGN-S01`–`IGN-S04`) and pinned stop-on-failure inputs |

### Actual specialists and Lead kickoff

| ID | Scope | Owner | Prerequisites |
| --- | --- | --- | --- |
| `IGN-A02` | Actual specialist qualification group | agent-starter | Independent Test and separate Review of `IGN-F01`, plus authorization for each of `IGN-L01`–`IGN-L04` |
| `IGN-L01` | Actual Tech Lead in Plan | agent-starter | Independent Test and separate Review of `IGN-F01`, plus separately accepted live scope and grants |
| `IGN-L02` | Actual Software Engineer in Build | agent-starter | `IGN-L01` and separate authorization |
| `IGN-L03` | Actual Quality Engineer in Test | agent-starter | `IGN-L02` and separate authorization |
| `IGN-L04` | Actual Peer Reviewer in Review | agent-starter | `IGN-L03` and separate authorization |
| `IGN-K02` | Actual Delivery Lead kickoff | agent-starter | Independent Test and separate Review of `IGN-F01`, completed `IGN-A02` (`IGN-L01`–`IGN-L04`), and separate accepted task and live grants under accepted kickoff policy |
| `IGN-A03` | Delivery Lead kickoff proof group | agent-starter | Both `IGN-K01` and `IGN-K02` proofs |

### Queue UI and deterministic ticket work

| ID | Scope | Owner | Prerequisites |
| --- | --- | --- | --- |
| `IGN-Q02` | One offline browser Queue panel | agent-starter | `IGN-Q01` |
| `IGN-Q03` | Multi-panel navigation and team isolation fixtures | agent-starter | `IGN-Q02` |
| `IGN-D01` | Standalone ticket creation, ownership and storage fixture | agent-starter | Qualified `IGN-Q02` integration, operator disposition of the storage and ownership draft and its proof inputs, and separate Build authorization |
| `IGN-D02` | Edit, cancel and save a ticket | agent-starter | `IGN-D01` |
| `IGN-D03` | Deliberate ticket deletion | agent-starter | `IGN-D02` |
| `IGN-D04` | Navigation and appearance group | agent-starter | Per selected unit. Core history and focus belong to `IGN-Q02` and `IGN-Q03`. |
| `IGN-D04-01` | Optional direct ticket link or picker | agent-starter | `IGN-Q03`, `IGN-D01` |
| `IGN-D04-02` | Optional theme and responsive shell | agent-starter | `IGN-Q02` |
| `IGN-D05` | Storyline, logs, messages and evidence group | agent-starter | Per selected unit. Extra Storyline parity is deferred. |
| `IGN-D05-01` | Optional recorded attempt and evidence inspection | agent-starter | `IGN-D01` |
| `IGN-D06` | Checks, run and recovery group | agent-starter | Per unit. Broader reset behavior requires separate selection. |
| `IGN-D06-01` | Confirm required checks and deliberately Start with scripted effects | agent-starter | `IGN-D03` |
| `IGN-D06-02` | Scripted failure, interrupt and explicit recovery | agent-starter | `IGN-D06-01` |
| `IGN-D07` | Broader deterministic ticket and UI exit gate | agent-starter | `IGN-Q02`, `IGN-D01`–`IGN-D03`, `IGN-D06-01`, `IGN-D06-02` and explicitly selected optional units |

### Deterministic workspace, team and agent management

| ID | Scope | Owner | Prerequisites |
| --- | --- | --- | --- |
| `IGN-M01` | Create, list, inspect and reopen a workspace | agent-starter | Scoped management owner and storage spec |
| `IGN-M02` | Update or explicitly archive a workspace | agent-starter | `IGN-M01` |
| `IGN-M03` | Instantiate, list and inspect a named agent | agent-starter | `IGN-M01` |
| `IGN-M04` | Update or explicitly retire a named agent | agent-starter | `IGN-M03` |
| `IGN-M05` | Explicitly create, list, inspect and reopen a team | agent-starter | `IGN-M01` |
| `IGN-M06` | Update team metadata and named-agent membership | agent-starter | `IGN-M04`, `IGN-M05` |
| `IGN-M07` | Explicitly retire a team | agent-starter | `IGN-M06` |

### Specialist composer

| ID | Scope | Owner | Prerequisites |
| --- | --- | --- | --- |
| `IGN-C01` | Fixture role and tool catalog and specialist definition contract | agent-starter | Scoped contract and role-capability policy |
| `IGN-C02` | Definition validation and qualification group | agent-starter | Separately scoped `IGN-C02-01`, `IGN-C02-02` and `IGN-C02-03` |
| `IGN-C02-01` | Generic structural XState JSON validation | **Actor-Web** | Scoped public format, binding metadata and validation-budget contract |
| `IGN-C02-02` | Application admission policy in fixtures | agent-starter | `IGN-C01`, qualified `IGN-C02-01` and accepted policy |
| `IGN-C02-03` | Bounded behavior qualification of an exact definition revision | agent-starter | `IGN-C02-01`, `IGN-C02-02` and scoped fixture bindings, invariants and check bounds |
| `IGN-C03` | Web chat composer with offline scripted responses | agent-starter | `IGN-Q02`, `IGN-C01`, applicable `IGN-C02-01`–`IGN-C02-03` contracts and a scoped chat draft and context contract |
| `IGN-C04` | Constrained management through chat tools and web forms | agent-starter | `IGN-C03`, applicable `IGN-M01`–`IGN-M07` units and accepted template publication, authorization and confirmation policy |
| `IGN-C05` | Instantiate a pinned specialist through fixture admission | agent-starter | `IGN-C01`, `IGN-C02-01`–`IGN-C02-03`, independent Test and separate Review of `IGN-F01`, and a scoped runtime binding contract |
| `IGN-C06` | Actual Lead composes a specialist through the management handoff | agent-starter | `IGN-C03`–`IGN-C05`, `IGN-F01` proof and separate accepted provider profile, context visibility, finite budget and management grants |

### Legacy Board retirement

| ID | Scope | Owner | Prerequisites |
| --- | --- | --- | --- |
| `IGN-R01` | Retire the legacy Board after replacement proof | agent-starter | `IGN-F01`, completed `IGN-A02` and `IGN-A03` (including `IGN-K01` and `IGN-K02`), `IGN-Q03`, `IGN-M01`–`IGN-M07`, `IGN-D07` and the ADR 0009 headless-first milestone. Separately accept removal scope and obtain final independent Test and separate Review. |

### Cross-repository handoffs

- **Actor-Web** owns `K01-HOST-01`. The public `subscribeToSystemEvents`
  observer was independently qualified on `3242a207` for ordinary handler
  faults in both production mailbox and explicit test modes. That result
  does not qualify the XState host repair.

  The first synchronous action repair (`6c9d3841`) passed Independent Test but
  failed Review: reentrant sends duplicated transitions, and a retired actor
  could overwrite its replacement's snapshot. The [replacement candidate](#k01-host-01-candidate-handoff)
  has passed builder checks only. Neither the old Test verdict nor its mutation
  exclusions apply to the new subject.

  After upstream qualification, **agent-starter** owns the separately
  authorized repack, repin and independent qualification of the exact K01
  consumer before the dependent fixture work.
  [Historical K01 host prerequisite](../agent-starter/workflows/console/slice-tracker.md#ign-k01-host-prerequisite)
- **Actor-Web** owns the runtime and packaged dependency side of the legacy
  `START_TICKET` compatibility diagnostic. The trace and fixture integration
  belong to **agent-starter**. This diagnostic has its own scope, apart from
  the K01 host finding and the Q02 integration pause.
  [Legacy trace and evidence](../agent-starter/workflows/console/slice-tracker.md#legacy-board-dev-and-specialist-test-traces)
- For proposed unattended execution, **Actor-Web Sprint 3** owns platform
  placement, recovery and cleanup evidence. The **agent-starter** operator
  journey covers disconnecting the Mac before dispatch or sandbox acquisition
  and inspecting the recorded result on return. The proposed acceptance case
  records plan `3449bdf7-e257-4807-a4ae-6f184efb8555`. The Sprint 2 loopback
  baseline covers process-loss recovery on one machine. Off-Mac proof needs
  separate scope and authorization.
  [Proposed Sprint 3 acceptance case](../agent-starter/workflows/console/slice-tracker.md#proposed-follow-up-unattended-execution) ·
  [Actor-Web Sprint 2 loopback design](docs/examples/agent-app-north-star.md#sprint-2-lose-a-process-not-the-task-identity)

The trusted agentlab installation retains credentials, privileged execution,
effective grants and persistence. The repository owners above are responsible
for their respective source, interfaces and evidence.
[Trusted agentlab boundary](../agent-starter/docs/decisions/0002-agentlab-boundary.md)

## K01-HOST-01 candidate handoff

**Subject:** `2e1ef0b30ea5e3f13e92869eb05d08394f51331f` (tree
`a5de290ccc8be6bfbdcbcef7aeed540185362956`, parent `d762b44c`).
Qualify this commit, not the documentation commit or a moving branch head.
The only production change is in `packages/actor-core-runtime/src/machine-actor.ts`.

### Builder reproduction

Use a clean checkout of the subject and its frozen lockfile (builder: Node
22.23.3, pnpm 10.15.1, XState 5.30.0). From the repository root:

```sh
pnpm --filter @actor-web/runtime exec vitest run src/unit/machine-action-failure.test.ts
pnpm --filter @actor-web/runtime test
pnpm --filter @actor-web/runtime build
pnpm --filter @actor-web/runtime typecheck
pnpm typecheck
pnpm architecture:check
```

The builder observed six failing regression cases before the repair. On the
candidate, all 21 focused tests passed; the runtime suite passed 895 tests
with 37 skipped. Contract compilation, both typechecks, architecture checks,
scoped Biome, and all 21 package export targets passed. These are reproduction
results, not an independent verdict.

### Independent acceptance

- **Projection and lifecycle.** Compare public behavior with `3242a207`
  (before the first repair) and `6c9d3841` (failed Review). A send from the
  startup projection should yield exactly `ready → work`; a hosted send from
  a raw native transition should yield `ready → work → finished`. Count actions
  as well as transitions. After stop/restart inside an action, the replacement
  must keep its snapshot, receive the next send once, and receive no events
  from the retired actor. An old fault still goes to the old caller. A healthy
  send stopped without replacement throws `TypeError`; keeping the wrapper
  idle afterward is an intentional change, not a historical guarantee.
- **Fault ownership.** In production mailbox and explicit test modes, establish
  readiness before the fault. Verify ask rejection with original `Error` identity
  or exact own `cause`, one reason-bearing `supervision-stop`, stopped snapshot,
  directory removal, cleanup, no replay/restart, and unsubscribe behavior.
  Public `send` still acknowledges enqueue only. Distinguish a fault drained
  inside a hosted send from one drained after that send returns, including on
  a retired startup mailbox. Check native startup, timer, invocation and raw
  faults, external observers with and without `error`, and a later send to an
  already errored actor.
- **Evidence and verdict.** Run fresh public-API behavioral, sensitivity,
  bounded property and scoped mutation checks. Keep receipts under a new
  candidate-specific evidence root; do not alter
  `.actor-web/qualification/k01-host-6c9d3841/`. Its 46 kills and one equivalent
  were assessed on different code. A separate reviewer must inspect this
  subject and its new Test evidence. Until both pass, `IGN-K01` stays blocked;
  even then, agent-starter owns the separate repack, repin and installed-consumer
  qualification. This handoff does not move a Board ticket.
