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
| `K01-HOST-01` | [XState host repair candidate](#k01-host-01-candidate-handoff); still blocks scripted kickoff | **Actor-Web** | Independent Test **INCOMPLETE** on frozen tree `1831cf07210c`; separate Review waits for Test **PASS** |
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
  could overwrite its replacement's snapshot. Later fixes addressed terminal
  fault readback and nested normalization. An earlier frozen tree (`077e36e9`)
  passed Test but failed Review on cross-realm error identity and delivery
  after actor replacement. The [current candidate](#k01-host-01-candidate-handoff)
  has an **INCOMPLETE** Independent Test verdict; no earlier pass transfers.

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

**2026-12-04 — Independent Test: INCOMPLETE. Separate Review: not started.
Recommendation: HOLD.** The subject is frozen, uncommitted tree
`1831cf07210c14e3518377d8d974c1c28213663c`, not repair commit `260469e8`
or the current branch tip.

The [sealed Test disposition](.actor-web/qualification/k01-component-1831cf07210c/run-r93xvadq/test-replacement-02nhrs62/test/disposition.json)
records 261 killed mutations, 16 scoped equivalents and 15 unexplained survivors
out of 292. The calibrated checks found no contract violation on the unmodified
candidate. The hold is for missing evidence, not a confirmed runtime defect.

The [coordinator’s final recommendation](.actor-web/qualification/k01-component-1831cf07210c/run-r93xvadq/final-recommendation-host-discovery/recommendation.json)
identifies observable differences for ten of the survivors and proposes scoped
equivalence for the other five. That accounts for all 292 inventoried mutations
(271 detected, 21 scoped equivalents). It neither changes the sealed verdict
nor proves that the inventory covers every changed behavior.

1. **Independent Test:** A nonauthor tester must replay the ten new witnesses
   with matched controls and verify the five equivalences against the recorded
   host decisions. For IDs `166`, `168` and `172`, equivalence applies only to
   machine admission when capability discovery is stable during import.
   Cover the omitted stop-hook construction and dependency wiring
   (`actor-system-impl.ts:986–994,1004,1024`) and the public `MACHINE` mapping
   (`actor-symbols.ts:13`) with calibrated mutations, or justify each omitted
   line individually. Seal a **new** disposition and manifest for the exact
   tree; preserve the existing verdict.
2. **Separate Review:** Only after a verified Test **PASS** may a reviewer
   distinct from the builder and tester review that same tree and sealed Test
   evidence. Independently replay the public fault and lifecycle controls,
   challenge the equivalences and coverage justifications, and record a
   separate verdict and manifest.

`agent-starter`’s `IGN-K01` Build and dependent `IGN-S01`–`IGN-S04` and
`IGN-F01` remain blocked. Even after both upstream passes, `agent-starter`
needs separate authorization to repack, repin and independently qualify the
exact installed runtime before resuming K01 Build. Neither upstream verdict
authorizes release or a Board move.

## Historical handoff: repair commit `260469e8`

The instructions below are retained for replay of the earlier repair only.
Their commit, bundle and evidence directory are **not** the current Test
subject. The historical handoff targeted commit
`260469e8fb27a25b73defc1d73439379bcb913ff`, tree
`a52980c742613f2d97d1cae81c37d36cbb5f8ba5`, parent `080759fc`.
Do not test the documentation commit, a branch tip, or an existing `dist`.
The [public fault contract](docs/site/guides/xstate-transitions.md#synchronous-action-faults)
and the cumulative lifecycle criteria below apply.

### Independent Test: setup and replay

Use a fresh tester and a detached worktree of the full repair SHA. Record the
commit/tree and clean tracked/index state before and after. Use Node 22.23.3,
pnpm 10.15.1 and locked XState 5.30.0. Run with a credential-free environment
and network denied; allow only loopback for audited fixture suites that need
it. From the detached worktree root, stop on any failed check:

```sh
(
set -eu
test "$(git rev-parse HEAD)" = 260469e8fb27a25b73defc1d73439379bcb913ff
test "$(git rev-parse 'HEAD^{tree}')" = a52980c742613f2d97d1cae81c37d36cbb5f8ba5
printf '%s  pnpm-lock.yaml\n' a0c860cdcc816ad214d67be570bf86f2c4e6cf313d5c95ac95b944bc300c2068 | shasum -a 256 -c -
pnpm install --offline --frozen-lockfile --ignore-scripts
pnpm --filter @actor-web/runtime build
pnpm --filter @actor-web/runtime exec vitest run src/unit/machine-action-failure.test.ts
pnpm --filter @actor-web/runtime typecheck
pnpm typecheck
pnpm architecture:check
pnpm exec biome check $(git diff-tree --no-commit-id --name-only -r HEAD)
pnpm test
)
```

`pnpm test` includes `pnpm --filter @actor-web/runtime test` (contract
compilation and Vitest). Report actual passes, skipped tests and skipped files.
Verify all 21 export targets, CJS/ESM loading, and strict driver and consumer
compilation (NodeNext CJS/ESM and bundler ESM, `skipLibCheck: false`).

For the original red/green comparison, use the read-only evidence supplied
alongside the main checkout, not the detached worktree. Set `R` to the
**absolute** `.actor-web/qualification/k01-normalize-ef06fe7b85d9/review-retry`
directory. It is not in Git; the scripts also need its sibling `test-worktree`
with its pinned XState installation. If the inputs are unavailable, report
that limitation rather than substituting a result. `R/subject.cjs` is the
bundle built from **failed** tree `077e36e941f61be0e9eb337d5c08f872cf819e97`.
First replay with that bundle: only foreign identity in the wrapper and both
mailboxes, and the `replace` emitter case, should fail their product assertions.
Retain the positive controls; a load failure or timeout is not a reproduction.
Then pass the **fresh candidate bundle** explicitly:

```sh
(
  set -eu
  B="$(pwd -P)/packages/actor-core-runtime/dist/index.cjs"
  cd "$R"
  shasum -a 256 -c <<'SUMS'
d6cf46b6d189b06ba3022b64445a422ec810592a85e2abec0b194405a8169dea  error-identity.cjs
31627b671182364933faa05eca4ff493e37b79eddaf1daef4c80db75300add83  emitter-generation.cjs
215f1f61f97c949ee22b13c2defd91a43ffa576953017842b024588034cc48b7  subject.cjs
SUMS
  export NODE_ENV=production
  for mode in native wrapper production-mailbox explicit-test; do
    for realm in same-realm other-realm; do
      node --unhandled-rejections=strict error-identity.cjs "$mode" "$realm" "$B"
    done
  done
  for variant in control replace; do
    node --unhandled-rejections=strict emitter-generation.cjs "$variant" "$B"
  done
)
```

**Builder baseline only:** five focused failures before the repair; 32/32
focused tests and 10/10 original witness cases green afterward. The workspace
reported 1,547 passes including 906 runtime passes (37 explicitly skipped,
18 skipped runtime files). The builder's `dist/index.cjs` SHA-256 was
`28cda189ce5fc07e525928e7b2dc70f97781c012cf5ceed679ca2ebf7a27ec95`.
Record the digest of the bundle actually used; these results are not Test evidence.

### Independent Test: acceptance and evidence

- **R1 — identity.** Throw an ordinary foreign `RangeError` from `node:vm`.
  Independently establish its brand (not local `instanceof Error`). The raw
  observer, wrapper throw/snapshot and both local ask modes must retain the
  original object. In each mailbox mode assert one action, one cleanup, and
  exactly one `supervision-stop` with `error: "input out of range"` (not just
  the reason). Exercise same-realm, non-Error, opaque proxy, lookalike, and
  portable/no-intrinsic controls; distinguish simulated fallback from a real browser.
- **R2 — callback acquisition.** Arm an `emit` getter that stops and starts the
  wrapper while obtaining the sink. Expect `(generation, state)` exactly
  `(1, ready), (2, ready), (2, advanced)`; the event generation equals the
  owner at every delivery. The replacement is ready before its own `GO` and
  advances once. Check the no-replacement control, logger and domain-event
  getters, lookup counts, callback receiver and positive delivery.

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
- **Terminal readback.** Exercise nested sends during normalization, subsequent
  sends to the faulted actor, and replacement during inspection. Nested sends
  must not re-inspect the cause, replay actions, or overwrite the replacement.
- **Sensitivity.** Write independent public-API oracles. Run bounded generated
  sequences in both modes with recorded seed, bounds, shrink and replay. Scope
  fresh mutations to the cumulative repair, including error classification,
  local ask/supervision and callback ownership. Record stock and instrumented
  controls, selector hits and observable differences. A crash in the harness,
  timeout or missing marker is not a kill; account for every survivor individually.

Write new logs and `test/disposition.json` under a fresh run directory in
`.actor-web/qualification/k01-host-260469e8/` in the main checkout. Record
tester/run identity, commit/tree, dependency and bundle digests, commands,
exit codes, counts, skips, failed or unrun gates and a SHA-256 manifest.
Do not edit the candidate or reuse an earlier evidence directory. A failing
assertion or missing required proof goes back to the builder, not to Review.

### Separate Review: decision and boundary

Only after a fresh Test **PASS**, a reviewer distinct from both builder and
tester verifies the same commit/tree and the sealed Test manifest. Trace error
classification through the wrapper, rejection, interceptor and supervision
paths; inspect generation checks across callback lookup, argument construction
and invocation. Independently replay R1/R2 with their controls and challenge
the oracles, skip accounting, native reporting and every proposed equivalent.
The four equivalents on `077e36e9` are not exclusions on this subject.

Write `review/disposition.json` and a separate manifest in that run directory.
Name the reviewer, subject, Test disposition digest, reproductions, findings,
limitations and verdict. Neither role repairs code during qualification.
`IGN-K01` stays blocked: even two upstream passes do not qualify the historical
`0.2.1` pin or authorize release, repack/repin, installed-consumer qualification,
downstream Build or a Board move. Those remain separate agent-starter work.
