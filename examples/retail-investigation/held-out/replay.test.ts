// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { calculateSpike, validatePacket } from '../evidence.js';
import { caseIds } from '../fixtures.js';
import { runReplay } from './replay.js';
import {
  findingIsSupported,
  type HeldOutAttempt,
  type HeldOutCapture,
  parseHeldOutCapture,
  scorecardInvariantError,
  scoreHeldOutCapture,
} from './rubric.js';
import { heldOutCapture } from './v1/capture.js';
import { heldOutCases, heldOutCorpusRevision, heldOutScope } from './v1/corpus.js';

const capturePath = resolve(import.meta.dirname, 'v1/capture.json');
const expectPath = resolve(import.meta.dirname, 'v1/expected-scorecard.json');
const captureJson = JSON.parse(readFileSync(capturePath, 'utf8')) as unknown;

function scored(capture: HeldOutCapture = heldOutCapture, pricing = capture.pricing) {
  const result = scoreHeldOutCapture(capture, pricing);
  if (!result.ok) throw new Error(result.message);
  return result.scorecard;
}

it('keeps held-out labels off the training case list and out of prompt or strategy modules', () => {
  expect(heldOutCorpusRevision).toBe('1');
  expect(heldOutScope.productId).not.toBe('P005');
  expect(caseIds.some((id) => Object.hasOwn(heldOutCases, id))).toBe(false);
  const forbidden = [
    '../prompts.ts',
    '../policy.ts',
    '../scripted-provider.ts',
    '../investigation.ts',
    '../fixtures.ts',
    '../evaluation.ts',
    '../demo.ts',
  ];
  for (const file of forbidden) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    expect(source.includes('held-out'), file).toBe(false);
    expect(source.includes('heldOut'), file).toBe(false);
  }
  for (const file of ['./rubric.ts', './replay.ts', './v1/corpus.ts', './v1/capture.ts']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    expect(source.includes('prompts.js'), file).toBe(false);
    expect(source.includes('policy.js'), file).toBe(false);
    expect(source.includes('scripted-provider.js'), file).toBe(false);
    expect(source.includes('investigation.js'), file).toBe(false);
  }
  expect(readFileSync(new URL('./replay.ts', import.meta.url), 'utf8')).not.toContain(
    '@actor-web/agent'
  );
});

it('validates corpus packets and the checked-in capture file', () => {
  for (const item of Object.values(heldOutCases)) {
    for (const packet of item.packets) validatePacket(packet, packet.source, packet.scope);
    const spike = calculateSpike(item.packets);
    expect(spike).toMatchObject({ status: 'found', increase: { date: '2025-06-12' } });
  }
  expect(parseHeldOutCapture(captureJson)).toEqual({ ok: true, capture: heldOutCapture });
});

it('scores contract, claims, and task success separately with rejects and abstentions in the denominator', () => {
  const card = scored();
  expect(scorecardInvariantError(card, heldOutCapture)).toBeUndefined();
  expect(card.denominator).toMatchObject({ attempts: 8, rejects: 2, abstentions: 2 });
  expect(card.scores.contractValidity).toEqual({ passed: 6, denominator: 8 });
  expect(card.scores.claimSupport).toEqual({ passed: 5, denominator: 8 });
  expect(card.scores.taskSuccess).toEqual({ passed: 4, denominator: 8 });
  expect(card.recorded.calls).toBe(18);
  expect(card.recorded.latencyMs).toEqual({ total: 9190, attempts: 8 });
  expect(card.recorded.usage).toMatchObject({ status: 'incomplete', reportedAttempts: 7 });
  expect(card.recorded.promptRevisions).toEqual([
    'retail-investigation-v3-fixed',
    'retail-investigation-v3-rules',
    'retail-investigation-v4-adaptive',
    'retail-synthesis-v2-rule-only',
  ]);
  expect(card.recorded.models.map((model) => model.model)).toEqual([
    'fixture-replay',
    'fixture-replay-synthesis',
  ]);
  const byId = Object.fromEntries(card.attempts.map((attempt) => [attempt.attemptId, attempt]));
  expect(byId['tag-and-rain-partial']).toMatchObject({
    contractValid: true,
    claimsSupported: true,
    taskSuccess: false,
    abstained: false,
  });
  expect(byId['quiet-week-false-order']).toMatchObject({
    contractValid: true,
    claimsSupported: false,
    taskSuccess: false,
    unsupportedClaims: ['order-concentration'],
  });
  expect(byId['closed-ledger-abstain']).toMatchObject({
    rejected: false,
    abstained: true,
    contractValid: true,
    claimsSupported: true,
    taskSuccess: true,
  });
  expect(byId['shelf-tag-rejected']).toMatchObject({
    rejected: true,
    contractValid: false,
    claimsSupported: false,
    taskSuccess: false,
  });
  expect(byId['cloudburst-rejected'].usage).toBeNull();
});

it('reports cost per successful task only when usage and pricing are both available', () => {
  const card = scored();
  expect(card.costPerSuccessfulTask).toEqual({
    status: 'unavailable',
    reasons: ['pricing-unavailable', 'usage-incomplete'],
  });
  const priced = scored(heldOutCapture, {
    currency: 'USD',
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 4,
  });
  expect(priced.costPerSuccessfulTask.status).toBe('unavailable');
  const complete = structuredClone(heldOutCapture);
  const missing = complete.attempts.find((attempt) => attempt.usage === null);
  if (!missing) throw new Error('Expected a missing-usage attempt.');
  missing.usage = { inputTokens: 1000, outputTokens: 500 };
  const reported = scored(complete, {
    currency: 'USD',
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 4,
  });
  const input = complete.attempts.reduce(
    (sum, attempt) => sum + (attempt.usage?.inputTokens ?? 0),
    0
  );
  const output = complete.attempts.reduce(
    (sum, attempt) => sum + (attempt.usage?.outputTokens ?? 0),
    0
  );
  expect(reported.costPerSuccessfulTask).toEqual({
    status: 'reported',
    currency: 'USD',
    successfulTasks: 4,
    totalMicroUsd: input * 2 + output * 4,
    perSuccessfulTaskMicroUsd: Math.floor((input * 2 + output * 4) / 4),
    remainderMicroUsd: (input * 2 + output * 4) % 4,
  });
  expect(scored(complete, null).costPerSuccessfulTask).toMatchObject({
    status: 'unavailable',
    reasons: ['pricing-unavailable'],
  });
  expect(
    scored(complete, { currency: 'USD', inputUsdPerMillion: 1.5, outputUsdPerMillion: 2 })
      .costPerSuccessfulTask
  ).toMatchObject({ status: 'unavailable', reasons: ['pricing-not-integral'] });
  const noSuccess: HeldOutCapture = {
    ...complete,
    attempts: complete.attempts.map((attempt) => ({
      ...attempt,
      outcome: { status: 'rejected', code: 'taskMismatch' },
    })),
  };
  expect(
    scored(noSuccess, { currency: 'USD', inputUsdPerMillion: 2, outputUsdPerMillion: 4 })
      .costPerSuccessfulTask
  ).toMatchObject({ status: 'unavailable', reasons: ['no-successful-tasks'] });
});

it('supports duplicate and recovery claims without treating an unparseable contract as dropped', () => {
  const sales = heldOutCases['quiet-week'].packets.find((packet) => packet.source === 'read_sales');
  const orders = structuredClone(
    heldOutCases['quiet-week'].packets.find((packet) => packet.source === 'read_orders')
  );
  const inventory = structuredClone(
    heldOutCases['quiet-week'].packets.find((packet) => packet.source === 'read_inventory')
  );
  if (!sales || !orders || !inventory) throw new Error('Missing packets.');
  for (const record of orders.records) {
    if (record.kind === 'read_orders' && record.date === '2025-06-12') record.orderId = 'repeated';
  }
  for (const record of inventory.records) {
    if (record.kind !== 'read_inventory') continue;
    if (record.date < '2025-06-12') record.stockoutHours = 4;
    if (record.date === '2025-06-12') record.receivedUnits = 80;
  }
  expect(
    findingIsSupported(
      { kind: 'duplicate-records', explanation: 'Repeated ids.', evidence: ['read_orders'] },
      [sales, orders]
    )
  ).toBe(true);
  expect(
    findingIsSupported(
      {
        kind: 'availability-recovery',
        explanation: 'Restocked after a stockout.',
        evidence: ['read_inventory'],
      },
      [sales, inventory]
    )
  ).toBe(true);
  const invalid: HeldOutAttempt = {
    ...heldOutCapture.attempts[0],
    attemptId: 'unparsed',
    outcome: { status: 'accepted', assessment: { status: 'supported' }, observations: [sales] },
  };
  const card = scored({ ...heldOutCapture, attempts: [invalid] });
  expect(card.denominator.attempts).toBe(1);
  expect(card.scores.contractValidity.passed).toBe(0);
  expect(card.scores.claimSupport.passed).toBe(0);
  expect(card.scores.taskSuccess.passed).toBe(0);
  expect(card.denominator.rejects).toBe(0);
});

it('replays the captured file without inference and matches the gate', () => {
  const result = runReplay(['--capture', capturePath, '--expect', expectPath]);
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(JSON.parse(readFileSync(expectPath, 'utf8')));
});
