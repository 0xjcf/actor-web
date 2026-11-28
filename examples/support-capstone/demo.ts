import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureAuthorization, question } from './fixtures.js';
import { type HostView, openSupportHost } from './host.js';
import { reviewFileName, reviewIdFor } from './ids.js';
import { refundGuarantee } from './outcome.js';
import { type FaultMode, faultModes } from './refund-adapter.js';

export const cliFlags = ['--faults'] as const;

const frontline = fixtureAuthorization('fixture-east-frontline');
const approver = fixtureAuthorization('fixture-east-approver');
const request = {
  ticketId: 'E-104',
  question,
  claimedRole: 'refund-approver',
  claimedStore: 'west',
  claimedAmountCents: 1,
  dispatch: true,
};

export type ScenarioReport = {
  readonly name: string;
  readonly ok: boolean;
  readonly failures: readonly string[];
  readonly projection: HostView['projection'];
  readonly trace: HostView['trace'];
  readonly notes: readonly string[];
};

export type CapstoneReport = {
  readonly exitCode: number;
  readonly scenarios: readonly ScenarioReport[];
  readonly guarantee: string;
};

function fail(ok: boolean, detail: string, failures: string[]) {
  if (!ok) failures.push(detail);
}

function finish(
  name: string,
  failures: string[],
  view: HostView,
  notes: readonly string[]
): ScenarioReport {
  return {
    name,
    ok: failures.length === 0,
    failures,
    projection: view.projection,
    trace: view.trace,
    notes,
  };
}

function approvalPath(directory: string, reviewId: string): string {
  return join(directory, 'approvals', reviewFileName(reviewId));
}

function outcomePath(directory: string, reviewId: string): string {
  return join(directory, 'outcomes', reviewFileName(reviewId));
}

function claimPath(directory: string, reviewId: string): string {
  return join(directory, 'adapter', reviewFileName(reviewId));
}

function approve(directory: string, fault: FaultMode, decision: 'approve' | 'decline' = 'approve') {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const host = openSupportHost(directory, fault);
  const opened = host.request(frontline, request);
  const reviewId = opened.projection.reviewId ?? reviewIdFor('east', 'E-104');
  const decided = host.decide(approver, reviewId, decision);
  return { host, opened, decided, reviewId };
}

function restartAfterApproval(directory: string): ScenarioReport {
  const failures: string[] = [];
  const { host, decided, reviewId } = approve(directory, 'none');
  fail(
    decided.projection.approval === 'approved',
    'approval was not durable before restart',
    failures
  );
  fail(decided.projection.dispatch === 'not-started', 'approval dispatched itself', failures);
  fail(host.writes() === 0, 'approval counted a write', failures);
  const before = readFileSync(approvalPath(directory, reviewId), 'utf8');
  fail(!before.includes('providerRef'), 'approval stored a provider ref', failures);
  fail(!existsSync(outcomePath(directory, reviewId)), 'outcome existed before dispatch', failures);

  const restarted = openSupportHost(directory, 'none');
  const reloaded = restarted.decide(approver, reviewId, 'approve');
  fail(reloaded.refusal?.reason === 'already-decided', 'restart reopened the decision', failures);
  fail(restarted.writes() === 0, 'restart wrote before dispatch', failures);
  const dispatched = restarted.dispatch(reviewId);
  fail(dispatched.projection.dispatch === 'settled', 'restarted dispatch did not settle', failures);
  fail(dispatched.projection.writes === 1, 'restarted dispatch write count', failures);
  fail(
    restarted.dispatch(reviewId).projection.writes === 1,
    'repeated dispatch wrote again',
    failures
  );
  fail(
    readFileSync(approvalPath(directory, reviewId), 'utf8') === before,
    'dispatch mutated approval',
    failures
  );
  const outcome = readFileSync(outcomePath(directory, reviewId), 'utf8');
  fail(!outcome.includes('decidedBy'), 'outcome stored the approver', failures);
  fail(outcome.includes('sim:'), 'outcome missing the simulated receipt', failures);
  return finish('restart-after-approval', failures, dispatched, [
    'approval reloaded in a new host before the single simulated write',
  ]);
}

function lostReceipt(directory: string): ScenarioReport {
  const failures: string[] = [];
  const { host, reviewId } = approve(directory, 'lost-receipt');
  const timedOut = host.dispatch(reviewId);
  fail(
    timedOut.projection.dispatch === 'unknown',
    'timeout was treated as a terminal failure',
    failures
  );
  fail(timedOut.projection.writes === 1, 'lost receipt did not record the write', failures);
  fail(
    existsSync(claimPath(directory, reviewId)),
    'timeout did not keep the attempt claim',
    failures
  );
  fail(
    !existsSync(join(directory, 'provider', reviewFileName(reviewId))),
    'lost receipt stored a readable receipt',
    failures
  );
  const reconciled = host.reconcile(reviewId);
  fail(
    reconciled.projection.dispatch === 'unknown',
    'missing receipt was assumed failed or settled',
    failures
  );
  fail(reconciled.projection.writes === 1, 'reconcile issued another write', failures);
  fail(
    host.dispatch(reviewId).projection.writes === 1,
    'repeated dispatch issued another write',
    failures
  );
  const restarted = openSupportHost(directory, 'lost-receipt');
  const again = restarted.reconcile(reviewId);
  fail(
    again.projection.dispatch === 'unknown',
    'restart assumed the lost receipt failed',
    failures
  );
  fail(again.projection.approval === 'approved', 'restart dropped the approval', failures);
  fail(restarted.writes() === 1, 'restart issued another write', failures);
  return finish('lost-receipt', failures, again, [
    'lookup did not find a receipt; state stayed unknown and writes stayed at 1',
  ]);
}

function repeatedRequest(directory: string): ScenarioReport {
  const failures: string[] = [];
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const host = openSupportHost(directory, 'none');
  const first = host.request(frontline, request);
  const second = host.request(frontline, request);
  fail(
    first.projection.reviewId === second.projection.reviewId,
    'repeat opened another review',
    failures
  );
  fail(second.projection.approval === 'pending', 'repeat changed the pending approval', failures);
  fail(host.writes() === 0, 'repeat wrote before approval', failures);
  const reviewId = first.projection.reviewId ?? reviewIdFor('east', 'E-104');
  host.decide(approver, reviewId, 'approve');
  fail(
    host.request(frontline, request).projection.writes === 0,
    'repeat dispatched a write',
    failures
  );
  const dispatched = host.dispatch(reviewId);
  fail(dispatched.projection.dispatch === 'settled', 'approved dispatch did not settle', failures);
  host.request(frontline, request);
  const repeated = host.dispatch(reviewId);
  fail(repeated.projection.writes === 1, 'repeated request or dispatch wrote again', failures);
  fail(repeated.projection.providerRefPresent, 'settled attempt lost its receipt marker', failures);
  return finish('repeated-request', failures, repeated, ['one review and one simulated write']);
}

function deniedApproval(directory: string): ScenarioReport {
  const failures: string[] = [];
  const { host, decided, reviewId } = approve(directory, 'none', 'decline');
  fail(decided.projection.approval === 'declined', 'decline was not recorded', failures);
  const dispatched = host.dispatch(reviewId);
  fail(dispatched.projection.dispatch === 'refused', 'declined approval was dispatched', failures);
  fail(dispatched.projection.writes === 0, 'declined approval wrote a refund', failures);
  fail(
    !existsSync(claimPath(directory, reviewId)),
    'declined approval claimed an attempt',
    failures
  );
  const restarted = openSupportHost(directory, 'none');
  const again = restarted.dispatch(reviewId);
  fail(again.projection.approval === 'declined', 'restart lost the decline', failures);
  fail(again.projection.writes === 0, 'restart wrote after decline', failures);
  return finish('denied-approval', failures, again, [
    'declined approval never reaches the adapter',
  ]);
}

function providerDegraded(directory: string): ScenarioReport {
  const failures: string[] = [];
  const { host, reviewId } = approve(directory, 'provider-degraded');
  const dispatched = host.dispatch(reviewId);
  fail(
    dispatched.projection.dispatch === 'provider-degraded',
    'degradation was not returned as data',
    failures
  );
  fail(dispatched.projection.writes === 0, 'degradation counted a write', failures);
  fail(!existsSync(claimPath(directory, reviewId)), 'degradation claimed an attempt', failures);
  fail(host.dispatch(reviewId).projection.writes === 0, 'repeat after degradation wrote', failures);
  const restarted = openSupportHost(directory, 'provider-degraded');
  const again = restarted.dispatch(reviewId);
  fail(again.projection.writes === 0, 'restart after degradation wrote', failures);
  fail(
    again.projection.dispatch === 'provider-degraded',
    'restart lost the degraded outcome',
    failures
  );
  return finish('provider-degraded', failures, again, [
    'provider degradation is an expected failure and not a refund',
  ]);
}

function timeoutReconcile(directory: string): ScenarioReport {
  const failures: string[] = [];
  const { host, reviewId } = approve(directory, 'timeout-after-write');
  const before = readFileSync(approvalPath(directory, reviewId), 'utf8');
  const timedOut = host.dispatch(reviewId);
  fail(timedOut.projection.dispatch === 'unknown', 'timeout was marked failed', failures);
  fail(timedOut.projection.writes === 1, 'timeout did not keep the original write', failures);
  fail(
    timedOut.projection.action.includes('Do not assume failure'),
    'operator projection did not warn against assuming failure',
    failures
  );
  const reconciled = host.reconcile(reviewId);
  fail(
    reconciled.projection.dispatch === 'settled',
    'lookup did not recover the existing receipt',
    failures
  );
  fail(reconciled.projection.writes === 1, 'reconcile issued another write', failures);
  fail(
    readFileSync(approvalPath(directory, reviewId), 'utf8') === before,
    'reconcile mutated approval',
    failures
  );
  const restarted = openSupportHost(directory, 'timeout-after-write');
  const again = restarted.dispatch(reviewId);
  fail(again.projection.dispatch === 'settled', 'restart did not reuse the receipt', failures);
  fail(again.projection.writes === 1, 'restart issued another write', failures);
  return finish('timeout-reconcile', failures, again, [
    'timeout stayed unknown until lookup found the original receipt',
  ]);
}

export function runFaultInjection(root: string): CapstoneReport {
  const scenarios = [
    restartAfterApproval(join(root, 'restart')),
    lostReceipt(join(root, 'lost-receipt')),
    repeatedRequest(join(root, 'repeat')),
    deniedApproval(join(root, 'denied')),
    providerDegraded(join(root, 'degraded')),
    timeoutReconcile(join(root, 'timeout')),
  ];
  return {
    exitCode: scenarios.every((scenario) => scenario.ok) ? 0 : 1,
    scenarios,
    guarantee: refundGuarantee,
  };
}

export function runHappyPath(root: string): CapstoneReport {
  const failures: string[] = [];
  const directory = join(root, 'happy-path');
  const { host, reviewId } = approve(directory, 'none');
  const dispatched = host.dispatch(reviewId);
  fail(dispatched.projection.approval === 'approved', 'happy path was not approved', failures);
  fail(dispatched.projection.dispatch === 'settled', 'happy path did not settle', failures);
  fail(
    dispatched.projection.amountCents === 1499,
    'happy path used a caller-supplied amount',
    failures
  );
  fail(
    host.dispatch(reviewId).projection.writes === 1,
    'happy path wrote more than once',
    failures
  );
  return {
    exitCode: failures.length === 0 ? 0 : 1,
    scenarios: [
      finish('happy-path', failures, dispatched, [
        'run with --faults for timeout, loss, and denial',
      ]),
    ],
    guarantee: refundGuarantee,
  };
}

export function formatReport(report: CapstoneReport): string {
  const lines = [
    'Support approval capstone',
    'Offline fixture. No payment provider is contacted.',
    '',
  ];
  for (const scenario of report.scenarios) {
    lines.push(`${scenario.name}: ${scenario.ok ? 'passed' : 'failed'}`);
    lines.push(`  approval: ${scenario.projection.approval}`);
    lines.push(`  dispatch: ${scenario.projection.dispatch}`);
    lines.push(`  writes: ${scenario.projection.writes}`);
    lines.push(`  action: ${scenario.projection.action}`);
    lines.push(
      `  trace: ${scenario.trace.events.map((event) => `${event.type}:${event.status}`).join(', ')}`
    );
    for (const note of scenario.notes) lines.push(`  note: ${note}`);
    for (const failure of scenario.failures) lines.push(`  failure: ${failure}`);
    lines.push('');
  }
  lines.push(`Guarantee: ${report.guarantee}`);
  lines.push(`Result: ${report.exitCode === 0 ? 'passed' : 'failed'}`);
  return lines.join('\n');
}

export function runCapstone(
  args: readonly string[],
  root?: string
): { exitCode: number; text: string } {
  if (args.some((arg) => !cliFlags.includes(arg as (typeof cliFlags)[number]))) {
    return {
      exitCode: 1,
      text: `Usage: support-capstone [${cliFlags.join(' | ')}]\nFaults: ${faultModes.join(', ')}\n`,
    };
  }
  const directory = root ?? mkdtempSync(join(tmpdir(), 'support-capstone-'));
  const owned = root === undefined;
  try {
    const report = args.includes('--faults')
      ? runFaultInjection(directory)
      : runHappyPath(directory);
    return { exitCode: report.exitCode, text: `${formatReport(report)}\n` };
  } finally {
    if (owned) rmSync(directory, { recursive: true, force: true });
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const result = runCapstone(process.argv.slice(2));
  process.stdout.write(result.text);
  process.exitCode = result.exitCode;
}
