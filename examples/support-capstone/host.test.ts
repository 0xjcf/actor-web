// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCapstone, runFaultInjection } from './demo.js';
import { canaries, question } from './fixtures.js';
import { openSupportHost } from './host.js';
import { planDispatch, planReconcile, refundGuarantee } from './outcome.js';

describe('idempotent refund recovery', () => {
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
    );
  });

  it('keeps timeout lookup separate from another write', () => {
    const attempt = {
      attemptId: 'attempt:review:east:E-104',
      reviewId: 'review:east:E-104',
      ticketId: 'E-104',
      store: 'east' as const,
      amountCents: 1499,
      currency: 'USD' as const,
      adapterGeneration: 1 as const,
    };
    expect(planDispatch(null, { status: 'unknown', attempt, reason: 'dispatch-timeout' })).toEqual({
      type: 'lookup',
      attempt,
    });
    expect(planReconcile({ status: 'awaiting-receipt', attempt })).toEqual({
      type: 'lookup',
      attempt,
    });
    expect(
      planDispatch(null, { status: 'provider-degraded', code: 'PROVIDER_UNAVAILABLE' }).type
    ).toBe('hold');
    expect(refundGuarantee).toContain('do not assume failure');
  });

  it('passes the offline fault walkthrough without leaking fixture secrets', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'support-faults-'));
    directories.push(directory);
    const report = runFaultInjection(directory);
    expect(report.exitCode).toBe(0);
    expect(report.scenarios.map((scenario) => scenario.name)).toEqual([
      'restart-after-approval',
      'lost-receipt',
      'repeated-request',
      'denied-approval',
      'provider-degraded',
      'timeout-reconcile',
    ]);
    const encoded = JSON.stringify(report);
    expect(encoded).not.toContain(canaries.question);
    expect(encoded).not.toContain(canaries.excerpt);
    expect(encoded).not.toContain(canaries.providerBody);
    expect(encoded).not.toContain('fixture-east-frontline');
    expect(encoded).not.toContain(question);
  });

  it('runs the CLI fault command offline and rejects unknown flags', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'support-cli-'));
    directories.push(directory);
    const faults = runCapstone(['--faults'], directory);
    expect(faults.exitCode).toBe(0);
    expect(faults.text).toContain('timeout-reconcile: passed');
    expect(faults.text).toContain('Do not assume failure');
    expect(faults.text).not.toContain(canaries.question);
    expect(faults.text).not.toContain(canaries.excerpt);
    expect(faults.text).not.toContain(canaries.providerBody);
    expect(faults.text).not.toContain('Bearer ');
    expect(runCapstone(['--live'], directory)).toMatchObject({ exitCode: 1 });
    const host = openSupportHost(directory);
    expect(host.writes()).toBe(0);
  });
});
