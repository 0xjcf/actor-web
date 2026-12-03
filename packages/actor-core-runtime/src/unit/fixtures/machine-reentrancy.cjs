// Run by machine-action-failure.test.ts in a bounded, strict Node process.
const assert = require('node:assert/strict');
const { createMachine, emit } = require('xstate');
const [bundle, scenario] = process.argv.slice(2);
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
else if (scenario === 'replace-during-readback') replaceDuringReadback();
else if (scenario === 'replace-during-stop') replaceDuringStop();
else errorReporting();
console.log(`verified:${scenario}`);
