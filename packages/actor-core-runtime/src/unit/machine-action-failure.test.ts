import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
let bundleDir: string | undefined;

// A fresh process exercises the public root against this checkout, not against
// a possibly stale dist or Vitest's own uncaught-exception handlers.
const witness = `
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { setTimeout: delay } = require('node:timers/promises');
const { types } = require('node:util');
const { runInNewContext } = require('node:vm');
const [bundle, mode, scenario] = process.argv.slice(1);
const { ask, createActorSystem, defineBehavior } = require(bundle);
const { assign, emit, fromPromise, setup } = createRequire(process.cwd() + '/package.json')('xstate');
const fault = new Error('provided-action-fault:' + mode + ':' + scenario);
const normalizedMessage = 'XState action threw a non-Error value';
const timeout = 2000;
const system = createActorSystem({
  nodeAddress: 'machine-fault-witness', defaultAskTimeout: timeout, shutdownTimeout: timeout,
});
if (mode === 'explicit-test') system.enableTestMode();

async function until(predicate, label) {
  const deadline = performance.now() + timeout;
  while (!(await predicate())) {
    assert(performance.now() < deadline, 'missing public observation: ' + label);
    await delay(1);
  }
}

const events = [];
const departedEvents = [];
const records = [];
const seen = (type, address) =>
  events.filter((event) => event.type === type && event.data?.address === address);
const spawn = (behavior, id) => system.spawn(behavior, { id, supervision: { strategy: 'stop' } });
const askType = (target, type) => ask(target, { type }, timeout);
const ready = (target) =>
  until(() => seen('actorSpawned', target.address).length === 1, target.address + ' spawn');

async function exerciseHosted(label, thrown, delivery) {
  const ledger = [];
  const machine = setup({ actions: {
    fail() {}, queueFailure() {}, mustNotRun() {},
  } }).createMachine({
    initial: 'idle',
    context: { count: 0 },
    states: {
      idle: { on: { BEGIN: 'ready' } },
      ready: { on: {
        INCREMENT: { actions: [assign({ count: ({ context }) => context.count + 1 }),
          emit(({ context }) => ({ type: 'count.changed', count: context.count }))] },
        FAULT: { target: 'broken', actions: 'fail' },
        QUEUE: { actions: 'queueFailure' },
        PENDING: { actions: 'mustNotRun' },
      } },
      broken: {},
    },
  }).provide({ actions: {
    fail() {
      ledger.push('effect');
      throw thrown;
    },
    queueFailure({ self }) {
      ledger.push('outer');
      self.send({ type: 'FAULT' });
      ledger.push('queued:' + self.getSnapshot().status);
      self.send({ type: 'PENDING' });
    },
    mustNotRun() { ledger.push('unexpected replay'); },
  } });

  const target = await spawn(defineBehavior().withMachine(machine)
    .onStart(() => { ledger.push('start'); })
    .onStop(() => { ledger.push('cleanup'); })
    .build(), label);
  await ready(target);
  assert.equal((await system.lookup(target.address))?.address, target.address);
  assert.equal(await target.isAlive(), true);
  const stopped = [];
  const counts = [];
  const transitions = [];
  const unsubSnapshot = target.subscribeSnapshot((snapshot) => {
    if (snapshot.status === 'stopped') stopped.push(snapshot.status);
  });
  const unsubEvents = target.subscribeEvent((event) => {
    if (event.type === 'count.changed') counts.push(event.count);
    if (event.type === 'xstate.transition') transitions.push([event.value, event.context.count]);
  });
  try {
    assert.deepEqual(await askType(target, 'FAULT'), { ok: false, error: {
      code: 'INVALID_TRANSITION', messageType: 'FAULT', state: 'idle', allowedTransitions: [],
    } });
    assert.deepEqual(await askType(target, 'BEGIN'), { value: 'ready', context: { count: 0 } });
    assert.deepEqual(await askType(target, 'INCREMENT'), { value: 'ready', context: { count: 1 } });
    assert.deepEqual(counts, [1]);
    assert.deepEqual(transitions, [['ready', 0], ['ready', 1]]);
    assert.deepEqual(ledger, ['start']);

    if (delivery === 'send') {
      assert.equal(await target.send({ type: 'FAULT' }), undefined, 'public send accepts the command');
    } else {
      const result = await askType(target, delivery === 'reentrant' ? 'QUEUE' : 'FAULT').then(
        (reply) => ({ kind: 'fulfilled', reply }),
        (error) => ({ kind: 'rejected', error }),
      );
      if (result.kind === 'fulfilled') {
        console.log('stale-fault-reply', JSON.stringify({
          label, address: target.address, reply: result.reply, ledger,
          status: target.getSnapshot().status, alive: await target.isAlive(),
        }));
        // Let an already scheduled native error report before failing on the reply.
        await delay(0);
      }
      assert.equal(result.kind, 'rejected', 'provided-action ask must reject, not return stale success');
      if (types.isNativeError(thrown)) {
        assert.equal(result.error, thrown, 'original Error identity');
      } else {
        assert(result.error instanceof Error);
        assert.equal(result.error.message, normalizedMessage);
        assert(Object.hasOwn(result.error, 'cause'), 'own cause, including undefined');
        assert.equal(result.error.cause, thrown, 'exact non-Error cause');
      }
    }
    await until(() => seen('actorStopped', target.address).length > 0, target.address + ' stop');
    await until(() => stopped.length > 0, target.address + ' stopped snapshot event');
    await until(() => target.getSnapshot().status === 'stopped', target.address + ' stopped snapshot');
    await until(async () => !(await target.isAlive()), target.address + ' dead ref');
    await until(async () => (await system.lookup(target.address)) === undefined, target.address + ' lookup removal');
    await until(async () => !(await system.listActors()).includes(target.address), target.address + ' directory removal');
    await until(() => ledger.includes('cleanup'), target.address + ' cleanup');
    assert.deepEqual(ledger, delivery === 'reentrant'
      ? ['start', 'outer', 'queued:active', 'effect', 'cleanup']
      : ['start', 'effect', 'cleanup']);
    records.push({ address: target.address, stopped, ledger: [...ledger], actualLedger: ledger,
      error: types.isNativeError(thrown) ? thrown.message : normalizedMessage });
  } finally {
    unsubEvents();
    unsubSnapshot();
  }
}

async function exerciseNative() {
  const entry = scenario === 'entry';
  const invoked = scenario === 'invoked';
  const after = 123456;
  let rejectInvocation;
  let fireDelayed;
  const originalSetTimeout = globalThis.setTimeout;
  const behavior = defineBehavior().withMachine(setup({
    actions: { fail() { throw fault; } },
    actors: { service: fromPromise(() => new Promise((_, reject) => { rejectInvocation = reject; })) },
  }).createMachine({
    initial: 'idle',
    states: {
      idle: { entry: entry ? 'fail' : undefined, on: { ARM: 'armed' } },
      armed: invoked ? { invoke: { src: 'service' } }
        : { after: { [after]: { actions: 'fail' } } },
    },
  })).build();
  // This monitor only records diagnostics; Node still terminates on the original exception.
  process.once('uncaughtExceptionMonitor', (error) => {
    if (error === fault && !events.some((event) => event.data?.reason === 'supervision-stop')) {
      console.log('native-uncaught:' + scenario);
    }
  });
  const target = await spawn(behavior, scenario);
  if (!entry) {
    await ready(target);
    globalThis.setTimeout = (callback, ms, ...args) => {
      const handle = originalSetTimeout(callback, ms, ...args);
      if (ms === after) {
        fireDelayed = () => {
          clearTimeout(handle);
          callback(...args);
        };
      }
      return handle;
    };
    try {
      assert.deepEqual(await askType(target, 'ARM'), { value: 'armed', context: {} });
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
    const trigger = invoked ? () => rejectInvocation(fault) : fireDelayed;
    assert.equal(typeof trigger, 'function');
    trigger();
  }
  // XState schedules reporting as a separate timer. No handler catches that exception.
  await delay(50);
  assert.fail('XState did not report the out-of-window fault globally');
}

async function main() {
  assert.equal(system.isTestMode(), mode === 'explicit-test');
  await system.start();
  assert.equal(system.isTestMode(), mode === 'explicit-test');
  system.subscribeToSystemEvents((event) => { events.push(event); });
  if (scenario !== 'hosted') {
    try {
      await exerciseNative();
    } finally {
      await system.stop();
    }
    return;
  }
  process.once('uncaughtExceptionMonitor', (error) => {
    if (error === fault) console.log('hosted-original-error-uncaught:' + mode);
  });
  const unsubscribe = system.subscribeToSystemEvents((event) => { departedEvents.push(event); });
  let departedCount;
  try {
    const peer = await spawn(defineBehavior().onMessage(({ message }) => ({ reply: message.type }))
      .build(), 'peer');
    await ready(peer);
    assert.equal(await askType(peer, 'BEFORE'), 'BEFORE');
    await exerciseHosted('direct', fault, 'ask');
    await exerciseHosted('other-realm', runInNewContext('new RangeError("input out of range")'), 'ask');
    await exerciseHosted('error-shaped', { name: 'Error', message: 'not an error', [Symbol.toStringTag]: 'Error' }, 'ask');
    await exerciseHosted('reentrant', new Error('reentrant-provided-action-fault:' + mode), 'reentrant');
    await exerciseHosted('undefined', undefined, 'ask');
    await exerciseHosted('zero', 0, 'ask');
    await exerciseHosted('false', false, 'ask');
    await exerciseHosted('object', {
      [Symbol.toPrimitive]() { throw new Error('host coerced an arbitrary thrown value'); },
    }, 'ask');
    await exerciseHosted('send', new Error('send-provided-action-fault:' + mode), 'send');
    assert.equal(await askType(peer, 'AFTER'), 'AFTER');
    departedCount = departedEvents.length;
    unsubscribe();
    const marker = await spawn(defineBehavior().onMessage(() => ({})).build(), 'marker');
    await ready(marker);
    assert.equal(departedEvents.length, departedCount);
    console.log('hosted-verified:' + mode);
  } finally {
    unsubscribe();
    await system.stop();
  }
  assert.equal(departedEvents.length, departedCount);
  assert.equal(events.filter((event) => event.type === 'stopped').length, 1);
  for (const { address, error, stopped, ledger, actualLedger } of records) {
    assert.equal(seen('actorSpawned', address).length, 1);
    assert.equal(seen('actorRestarted', address).length, 0);
    assert.deepEqual(seen('actorStopped', address).map((event) => event.data), [
      { address, reason: 'supervision-stop', error },
    ]);
    assert.deepEqual(stopped, ['stopped']);
    assert.deepEqual(actualLedger, ledger);
  }
  console.log('cleanup-verified:' + mode);
}
void main();
`;

function runWitness(mode: string, scenario: string) {
  if (!bundleDir) throw new Error('Witness bundle was not built');
  return spawnSync(
    process.execPath,
    [
      '--unhandled-rejections=strict',
      '--input-type=commonjs',
      '-e',
      witness,
      join(bundleDir, 'index.cjs'),
      mode,
      scenario,
    ],
    {
      cwd: packageRoot,
      env: { ...process.env, NODE_ENV: 'production', NODE_PATH: join(packageRoot, 'node_modules') },
      encoding: 'utf8',
      timeout: 12_000,
    }
  );
}

describe('MachineActor synchronous XState action faults', () => {
  beforeAll(async () => {
    bundleDir = await mkdtemp(join(tmpdir(), 'actor-web-machine-fault-'));
    const tsup = createRequire(import.meta.url).resolve('tsup/dist/cli-default.js');
    const bundle = spawnSync(
      process.execPath,
      [
        tsup,
        'src/index.ts',
        'src/machine-actor.ts',
        '--format',
        'cjs',
        '--out-dir',
        bundleDir,
        '--silent',
      ],
      { cwd: packageRoot, encoding: 'utf8', timeout: 12_000 }
    );
    expect(bundle.error).toBeUndefined();
    expect(bundle.status, `${bundle.stdout}\n${bundle.stderr}`).toBe(0);
  }, 15_000);

  afterAll(async () => {
    if (bundleDir) await rm(bundleDir, { force: true, recursive: true });
  });

  it.each(['production-mailbox', 'explicit-test'])(
    'routes only hosted synchronous faults through ask and supervision (%s)',
    (mode) => {
      const child = runWitness(mode, 'hosted');
      expect(child.error).toBeUndefined();
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
      expect(child.stdout).toContain(`hosted-verified:${mode}`);
      expect(child.stdout).toContain(`cleanup-verified:${mode}`);
    },
    15_000
  );

  it.each(['entry', 'delayed', 'invoked'])(
    'leaves native XState %s faults outside the hosted send window',
    (scenario) => {
      const child = runWitness('production-mailbox', scenario);
      expect(child.error).toBeUndefined();
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(child.stdout).toContain(`native-uncaught:${scenario}`);
      expect(child.stderr).toContain(`provided-action-fault:production-mailbox:${scenario}`);
    },
    15_000
  );

  const nativeExitScenarios = [
    'external-missing-error',
    'startup-queued-error',
    'raw-terminal-error',
    'raw-opaque-terminal',
    'normalize-native',
    'retired-queued-error',
    'replace-during-readback',
  ];
  it.each([
    ...nativeExitScenarios,
    'startup',
    'raw',
    'bounded',
    'stop',
    'replace',
    'replace-error',
    'startup-replacement',
    'external-handled',
    'external-count',
    'nested-queued-error',
    'hosted-opaque-terminal',
    'normalize-nested',
    'normalize-replace',
    'normalize-observer',
    'replace-during-stop',
    'replace-in-emit-getter',
    'replace-in-logger-getter',
    'replace-in-domain-getter',
    'native-error-brand',
    'portable-error-brand',
  ])('preserves internal wrapper behavior: %s', (scenario) => {
    if (!bundleDir) throw new Error('Witness bundle was not built');
    const native = nativeExitScenarios.includes(scenario);
    const child = spawnSync(
      process.execPath,
      [
        '--unhandled-rejections=strict',
        'src/unit/fixtures/machine-reentrancy.cjs',
        join(bundleDir, 'machine-actor.cjs'),
        scenario,
      ],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          NODE_PATH: join(packageRoot, 'node_modules'),
        },
        encoding: 'utf8',
        timeout: 5000,
      }
    );
    expect(child.error).toBeUndefined();
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(native ? 1 : 0);
    expect(child.stdout).toContain(`verified:${scenario}`);
    expect(child.stdout.includes('original-native-report')).toBe(native);
    if (scenario === 'external-count') expect(child.stdout).toContain('verified-single-report');
  });
});
