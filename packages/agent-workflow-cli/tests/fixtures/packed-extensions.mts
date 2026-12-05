import type { ActorAgentLlmProvider } from '@actor-web/agent';
import { createRuntimeHostFromFile, executeCommand, type RuntimeHost } from '@actor-web/cli';
import {
  collectLatticeSubscriptions,
  createEventStoreLatticeJournal,
  dependsOn,
  type LatticeEvent,
  type LatticeJournal,
  type LatticeRuntimeScheduler,
  lattice,
  wireLatticeRuntime,
} from '@actor-web/lattice';
import { defineBehavior, startRuntime } from '@actor-web/runtime';
import { defineTopology, node } from '@actor-web/runtime/topology';

const provider: ActorAgentLlmProvider = ({ messages }) => ({
  ok: true,
  value: { message: { role: 'assistant', content: `hosted:${messages.at(-1)?.content}` } },
});
const hosted = await createRuntimeHostFromFile('./packed-hosted-topology.mjs', {
  agent: { llm: provider },
});
if (!hosted.ok) throw new Error(hosted.error);
const host: RuntimeHost = hosted.value;
try {
  const status = await executeCommand(host, 'status', new Map());
  if (!status.ok || !status.lines.includes('mode=in-process node=local')) {
    throw new Error('Operator status did not report the packed host.');
  }
  const response = await host.ask('agent', '{"type":"START_AGENT","prompt":"fixture"}');
  if (!response.ok || !JSON.stringify(response.value).includes('"content":"hosted:fixture"')) {
    throw new Error(`The packed host did not run the provider: ${JSON.stringify(response)}`);
  }
} finally {
  await host.stop();
}

const baseJournal = createEventStoreLatticeJournal();
let writes = 0;
const journal: LatticeJournal = {
  async append(...args) {
    writes += args[1].length;
    return baseJournal.append(...args);
  },
  replay: baseJournal.replay,
};
let stopped = false;
const scheduler: LatticeRuntimeScheduler = {
  now: () => 0,
  scheduleEvery: () => () => {
    stopped = true;
  },
};
const artifact = { type: 'build.receipt', key: 'revision-1' };
const observer = defineBehavior<
  Extract<LatticeEvent, { type: 'DEPENDENCY_SATISFIED' }> | { type: 'READ' }
>()
  .withContext({ artifactKey: '' })
  .on({
    DEPENDENCY_SATISFIED: ({ message }) => ({
      context: { artifactKey: message.artifacts[0]?.key ?? '' },
    }),
    READ: ({ context }) => ({ reply: context.artifactKey }),
  });
const topology = defineTopology({
  nodes: { local: node('local') },
  actors: {
    evidence: lattice({ id: 'evidence', node: 'local', journal }),
    observer: dependsOn({
      id: 'observer',
      node: 'local',
      behavior: observer,
      dependencies: [{ lattice: 'evidence', requires: [artifact] }],
    }),
  },
});
if (
  !collectLatticeSubscriptions(topology).some(
    ({ from, to }) => from === 'evidence' && to === 'observer'
  )
) {
  throw new Error('The public Lattice inspection API did not expose the delivery edge.');
}
const runtime = await startRuntime(topology);
try {
  const wiring = await wireLatticeRuntime(runtime, { scheduler });
  try {
    await runtime.actors.evidence.send({
      type: 'PUBLISH_ARTIFACT',
      artifact: { ...artifact, producer: 'builder', publishedAt: 100, payload: {} },
    });
    await runtime.nodes.local?.system.flush();
    const observed = await runtime.actors.observer.ask({ type: 'READ' });
    const observedKey: string = observed;
    // @ts-expect-error READ infers a string reply rather than any.
    void (observed satisfies number);
    if (observedKey !== artifact.key || writes !== 2) {
      throw new Error('Lattice did not journal the facts and deliver the activation.');
    }
  } finally {
    await wiring.stop();
  }
  if (!stopped) throw new Error('Lattice wiring did not release the custom scheduler.');
} finally {
  await runtime.stop();
}
