// Run by machine-action-failure.test.ts in a bounded, strict Node process.
const assert = require('node:assert/strict');
const { createMachine, emit } = require('xstate');
const [bundle, scenario] = process.argv.slice(2);
if (scenario === 'portable-error-brand') {
  // Exercise engines without either intrinsic in this isolated child only.
  Error.isError = undefined;
  process.getBuiltinModule = undefined;
}
const { MachineActor } = require(bundle);
const fault = new Error(`wrapper fault: ${scenario}`);
const view = (wrapper) => {
  const { status, value, context } = wrapper.getSnapshot();
  return [status, value, context.generation];
};

function projection() {
  const raw = scenario === 'raw';
  const projections = [];
  let actions = 0;
  let sends = 0;
  const step = () => ++actions;
  const wrapper = new MachineActor(
    'projection',
    createMachine({
      initial: 'ready',
      states: {
        ready: { on: { BEGIN: { target: 'work', actions: step } } },
        work: { on: { NEXT: { target: 'finished', actions: step } } },
        finished: {},
      },
    }),
    {
      emit(e) {
        projections.push(e.value);
        // Bound even the broken live-Set loop: a duplicate must be an assertion failure.
        if (e.value === (raw ? 'work' : 'ready') && sends < (scenario === 'bounded' ? 3 : 1)) {
          ++sends;
          wrapper.send({ type: raw ? 'NEXT' : 'BEGIN' });
        }
      },
    }
  );
  wrapper.start();
  if (raw) wrapper.getXStateActor().send({ type: 'BEGIN' });
  assert.deepEqual(projections, raw ? ['ready', 'work', 'finished'] : ['ready', 'work']);
  assert.equal(sends, 1);
  assert.equal(actions, raw ? 2 : 1);
  wrapper.stop();
}

function errorBrand() {
  const foreign = require('node:vm').runInNewContext('new RangeError("foreign")');
  for (const [thrown, preserve] of [
    [foreign, true],
    [new DOMException('aborted', 'AbortError'), true],
    [Object.create(Error.prototype), false],
    [Object.create(DOMException.prototype), false],
    [{ [Symbol.toStringTag]: 'Error' }, false],
  ]) {
    const wrapper = new MachineActor(
      'brand',
      createMachine({
        initial: 'ready',
        states: {
          ready: {
            on: {
              FAIL: {
                actions() {
                  throw thrown;
                },
              },
            },
          },
        },
      })
    );
    wrapper.start();
    assert.throws(
      () => wrapper.send({ type: 'FAIL' }),
      (error) => {
        assert.equal(wrapper.getSnapshot().error, error);
        return preserve ? error === thrown : error instanceof Error && error.cause === thrown;
      }
    );
    wrapper.stop();
  }
}

function monitorNative(expected = fault) {
  process.once('uncaughtExceptionMonitor', (error, origin) => {
    if (error === expected && origin === 'uncaughtException') console.log('original-native-report');
  });
}

function lifecycle() {
  let generation = 0;
  let insideStop;
  let replacement;
  const projections = [];
  const domain = [];
  const wrapper = new MachineActor(
    'lifecycle',
    createMachine({
      context: () => ({ generation: ++generation }),
      initial: 'ready',
      states: {
        ready: {
          on: {
            RESET: {
              target: 'old',
              actions: [
                () => {
                  wrapper.stop();
                  insideStop = view(wrapper);
                  if (scenario !== 'stop') {
                    wrapper.start();
                    replacement = wrapper.getXStateActor();
                    wrapper.send({ type: 'ADVANCE' });
                    if (scenario === 'replace-error') throw fault;
                  }
                },
                emit({ type: 'retired.event' }),
              ],
            },
            ADVANCE: 'live',
          },
        },
        old: {},
        live: { on: { NEXT: 'finished' } },
        finished: {},
      },
    }),
    {
      emit(e) {
        if (e.type === 'xstate.transition') projections.push([e.context.generation, e.value]);
        else domain.push(e.type);
      },
    }
  );
  wrapper.start();
  const first = wrapper.getXStateActor();
  const send = () => wrapper.send({ type: 'RESET' });
  if (scenario === 'stop') assert.throws(send, TypeError);
  else if (scenario === 'replace-error') assert.throws(send, (e) => e === fault);
  else send();
  assert.deepEqual(insideStop, ['idle', 'idle', undefined]);
  assert.deepEqual(domain, []);
  if (scenario === 'stop') {
    assert.equal(wrapper.getXStateActor(), undefined);
    assert.deepEqual(view(wrapper), insideStop);
    assert.deepEqual(projections, [[1, 'ready']]);
  } else {
    assert.notEqual(replacement, first);
    assert.equal(wrapper.getXStateActor(), replacement);
    assert.deepEqual(view(wrapper), ['running', 'live', 2]);
    assert.equal(wrapper.getSnapshot().error, undefined);
    wrapper.send({ type: 'NEXT' });
    assert.deepEqual(projections, [
      [1, 'ready'],
      [2, 'ready'],
      [2, 'live'],
      [2, 'finished'],
    ]);
    wrapper.stop();
  }
}

function replaceDuringCallbackLookup() {
  const domain = scenario === 'replace-in-domain-getter';
  const hook = scenario === 'replace-in-logger-getter' ? 'logger' : 'emit';
  let armed = false;
  let generation = 0;
  let lookups = 0;
  const received = [];
  const deps = {
    get [hook]() {
      ++lookups;
      if (armed) {
        armed = false;
        wrapper.stop();
        wrapper.start();
      }
      return function receive(event, data) {
        assert.equal(this, deps);
        const owner = wrapper.getSnapshot().context.generation;
        received.push([
          event.value ?? data?.value ?? event.type,
          event.context?.generation ?? owner,
          owner,
        ]);
      };
    },
  };
  const wrapper = new MachineActor(
    'callback-lookup',
    createMachine({
      context: () => ({ generation: ++generation }),
      initial: 'ready',
      states: {
        ready: {
          on: { GO: { target: 'advanced', actions: domain ? emit({ type: 'changed' }) : [] } },
        },
        advanced: {},
      },
    }),
    deps
  );
  wrapper.start();
  armed = true;
  wrapper.send({ type: 'GO' });
  assert.deepEqual(view(wrapper), ['running', 'ready', 2]);
  wrapper.send({ type: 'GO' });
  assert.deepEqual(view(wrapper), ['running', 'advanced', 2]);
  assert.deepEqual(received, [
    ['ready', 1, 1],
    ['ready', 2, 2],
    ...(domain ? [['changed', 2, 2]] : []),
    ['advanced', 2, 2],
  ]);
  assert.equal(lookups, received.length + 1, 'one lookup per delivery attempt');
  wrapper.stop();
}

function startupReplacement() {
  let generation = 0;
  let original;
  let statusAtReturn;
  let faultCalls = 0;
  const queuedFault = scenario === 'retired-queued-error';
  const projected = [];
  const logged = [];
  const wrapper = new MachineActor(
    'startup-replacement',
    createMachine({
      context: () => ({ generation: ++generation }),
      initial: 'ready',
      states: {
        ready: {
          on: {
            FAIL: {
              actions() {
                ++faultCalls;
                throw fault;
              },
            },
          },
        },
      },
    }),
    {
      emit(e) {
        projected.push(e.context.generation);
        if (original) return;
        original = wrapper.getXStateActor();
        // The startup mailbox hasn't drained yet. stop() keeps its current item.
        if (queuedFault) original.send({ type: 'FAIL' });
        const inspection = original.system.inspect((item) => {
          if (
            item.type === '@xstate.event' &&
            item.actorRef === original &&
            item.event.type === 'PROBE'
          ) {
            wrapper.stop();
            wrapper.start();
          }
        });
        try {
          wrapper.send({ type: 'PROBE' });
          statusAtReturn = original.getSnapshot().status;
        } finally {
          inspection.unsubscribe();
        }
      },
      logger(_message, { value }) {
        logged.push(value);
      },
    }
  );
  if (queuedFault) monitorNative();
  wrapper.start();
  assert.equal(statusAtReturn, 'active');
  assert.equal(original.getSnapshot().status, queuedFault ? 'error' : 'stopped');
  assert.equal(faultCalls, queuedFault ? 1 : 0);
  assert.deepEqual(projected, [1, 2]);
  assert.deepEqual(logged, ['ready']);
  assert.deepEqual(view(wrapper), ['running', 'ready', 2]);
  wrapper.stop();
}

function opaqueTerminal() {
  const raw = scenario === 'raw-opaque-terminal' || scenario === 'normalize-native';
  const nested = ['normalize-nested', 'normalize-replace', 'normalize-native'].includes(scenario);
  const replace = scenario === 'normalize-replace';
  let probes = 0;
  let faultActions = 0;
  let laterActions = 0;
  const callbackSends = [];
  const thrown = new Proxy(
    {},
    {
      getPrototypeOf() {
        if (++probes === 1 && nested) {
          for (let i = 0; i < 2; ++i) {
            const before = probes;
            wrapper.send({ type: 'NEXT' });
            callbackSends.push(probes - before);
          }
          if (replace) {
            wrapper.stop();
            wrapper.start();
            wrapper.send({ type: 'NEXT' });
          }
        }
        throw fault;
      },
    }
  );
  const wrapper = new MachineActor(
    'opaque',
    createMachine({
      initial: 'ready',
      states: {
        ready: {
          on: {
            FAIL: {
              actions() {
                ++faultActions;
                throw thrown;
              },
            },
            NEXT: {
              actions() {
                ++laterActions;
              },
            },
          },
        },
      },
    })
  );
  wrapper.start();
  const actor = wrapper.getXStateActor();
  const reports = [];
  actor.subscribe({
    error(error) {
      reports.push(error);
      if (scenario === 'normalize-observer') {
        const before = probes;
        wrapper.send({ type: 'NEXT' });
        callbackSends.push(probes - before);
      }
    },
  });
  let hosted;
  if (raw) {
    monitorNative(thrown);
    actor.send({ type: 'FAIL' });
  } else {
    assert.throws(
      () => wrapper.send({ type: 'FAIL' }),
      (error) => {
        hosted = error;
        return error instanceof Error && Object.hasOwn(error, 'cause') && error.cause === thrown;
      }
    );
    if (nested) assert.deepEqual(callbackSends, [0, 0], 'only the outer send inspects the fault');
    if (scenario === 'normalize-observer') assert.deepEqual(callbackSends, [0]);
    if (replace) {
      assert.equal(probes, 1);
      assert.equal(faultActions, 1);
      assert.deepEqual(reports, [thrown]);
      assert.notEqual(wrapper.getXStateActor(), actor);
      assert.equal(wrapper.getSnapshot().status, 'running');
      assert.equal(wrapper.getSnapshot().error, undefined);
      assert.equal(laterActions, 1);
      wrapper.send({ type: 'NEXT' });
      assert.equal(laterActions, 2);
      wrapper.stop();
      return;
    }
    assert.equal(wrapper.getSnapshot().error, hosted);
  }
  const probesAfterFault = probes;
  wrapper.send({ type: 'NEXT' });
  wrapper.send({ type: 'NEXT' });
  if (scenario === 'normalize-native') {
    assert.deepEqual(callbackSends, [0, 0]);
    assert.equal(probes, 1, 'raw terminal readback also inspects only once');
  }
  assert.equal(wrapper.getSnapshot().status, 'error');
  assert.equal(wrapper.getSnapshot().error, hosted);
  if (!raw) assert.equal(probes, probesAfterFault, 'must not inspect a hosted cause again');
  assert.equal(faultActions, 1);
  assert.equal(laterActions, 0);
  assert.equal(reports.length, 1);
  assert.equal(reports[0], thrown);
  wrapper.stop();
  wrapper.start();
  wrapper.send({ type: 'NEXT' });
  assert.equal(laterActions, 1);
  assert.equal(wrapper.getSnapshot().error, undefined);
  wrapper.stop();
}

function replaceDuringReadback() {
  let generation = 0;
  let armed = false;
  const thrown = new Proxy(fault, {
    getPrototypeOf(target) {
      if (armed) {
        armed = false;
        wrapper.stop();
        wrapper.start();
      }
      return Reflect.getPrototypeOf(target);
    },
  });
  const wrapper = new MachineActor(
    'readback',
    createMachine({
      context: () => ({ generation: ++generation }),
      initial: 'ready',
      states: {
        ready: {
          on: {
            FAIL: {
              actions() {
                throw thrown;
              },
            },
          },
        },
      },
    })
  );
  monitorNative(thrown);
  wrapper.start();
  wrapper.getXStateActor().send({ type: 'FAIL' });
  // Inspecting the raw error while projecting a pre-existing terminal snapshot
  // can execute user code. A check only before building the public snapshot is too early.
  armed = true;
  wrapper.send({ type: 'LATER' });
  assert.equal(armed, false);
  assert.deepEqual(view(wrapper), ['running', 'ready', 2]);
  wrapper.stop();
}

function replaceDuringStop() {
  let generation = 0;
  const wrapper = new MachineActor(
    'stop-complete',
    createMachine({
      context: () => ({ generation: ++generation }),
      initial: 'ready',
      states: { ready: {} },
    })
  );
  wrapper.start();
  const old = wrapper.getXStateActor();
  old.subscribe({
    complete() {
      wrapper.stop();
      wrapper.start();
    },
  });
  wrapper.stop();
  assert.notEqual(wrapper.getXStateActor(), old);
  assert.deepEqual(view(wrapper), ['running', 'ready', 2]);
  wrapper.stop();
}

function errorReporting() {
  let effects = 0;
  let external = 0;
  let queuedReturned = false;
  const wrapper = new MachineActor(
    'reporting',
    createMachine({
      initial: 'ready',
      states: {
        ready: {
          on: {
            QUEUE: {
              actions() {
                wrapper.send({ type: 'FAIL' });
                queuedReturned = true;
              },
            },
            FAIL: {
              actions() {
                ++effects;
                throw fault;
              },
            },
          },
        },
      },
    }),
    {
      emit() {
        if (scenario === 'startup-queued-error' && !queuedReturned) {
          wrapper.send({ type: 'FAIL' });
          queuedReturned = true;
        }
      },
    }
  );
  if (scenario === 'external-count') {
    // The strict missing-error case exits on the first report. Its companion
    // keeps this child alive to detect any second report of the same fault.
    let reports = 0;
    const count = (e, origin) => {
      if (e !== fault || origin !== 'uncaughtException') throw e;
      ++reports;
    };
    process.on('uncaughtException', count);
    process.once('beforeExit', () => {
      process.off('uncaughtException', count);
      assert.equal(reports, 1);
      console.log('verified-single-report');
    });
  } else {
    monitorNative();
  }
  wrapper.start();
  const native = wrapper.getXStateActor();
  if (scenario === 'startup-queued-error') {
    assert.equal(queuedReturned, true);
  } else {
    native.subscribe({
      error(e) {
        assert.equal(e, fault);
        ++external;
      },
    });
    if (scenario === 'external-missing-error' || scenario === 'external-count')
      native.subscribe({});
    if (scenario === 'raw-terminal-error') {
      native.send({ type: 'FAIL' });
      assert.equal(native.getSnapshot().error, fault);
      // A pre-existing error isn't owned by the next hosted delivery.
      wrapper.send({ type: 'LATER' });
    } else {
      const nested = scenario === 'nested-queued-error';
      assert.throws(
        () => wrapper.send({ type: nested ? 'QUEUE' : 'FAIL' }),
        (e) => e === fault
      );
      assert.equal(queuedReturned, nested);
    }
    assert.equal(external, 1);
  }
  assert.equal(effects, 1);
  assert.equal(wrapper.getSnapshot().error, fault);
}

if (['startup', 'raw', 'bounded'].includes(scenario)) projection();
else if (['stop', 'replace', 'replace-error'].includes(scenario)) lifecycle();
else if (['startup-replacement', 'retired-queued-error'].includes(scenario)) startupReplacement();
else if (
  [
    'hosted-opaque-terminal',
    'raw-opaque-terminal',
    'normalize-nested',
    'normalize-replace',
    'normalize-native',
    'normalize-observer',
  ].includes(scenario)
)
  opaqueTerminal();
else if (scenario === 'replace-during-readback') replaceDuringReadback();
else if (scenario === 'replace-during-stop') replaceDuringStop();
else if (scenario.startsWith('replace-in-')) replaceDuringCallbackLookup();
else if (scenario.endsWith('error-brand')) errorBrand();
else errorReporting();
console.log(`verified:${scenario}`);
