import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  findLocalRuntimeActorAccess,
  readLocalRuntimeCheckOptions,
} from './check-local-runtime-actor-access.mjs';

test('rejects compatibility aliases on runtimes and nodes but allows keyed and unrelated APIs', () => {
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const runtimeFile = path.join(repo, 'packages/actor-core-runtime/src/actor-web-client.ts');
  const fixtureFile = path.join(repo, 'examples/local-runtime-actor-access.fixture.ts');
  const fixture = `import { startRuntime } from '@actor-web/runtime/browser';
import { actor, defineTopology, node } from '@actor-web/runtime/topology';
const topology = defineTopology({
  nodes: { local: node('local') },
  actors: { counter: actor({ id: 'counter', node: 'local' }) },
});
const host = await startRuntime(topology);
host.actors.counter.ask({ type: 'READ' });
host.actors.counter.readModel();
host.nodes.local?.actors.counter.require();
const other = { counter: {}, requireActor() {}, actor() {} };
other.counter;
other.requireActor();
other.actor();
host.counter.send({ type: 'ADD' });
host['counter'];
const { counter: legacy } = host;
const { counter } = host.actors;
counter.actor();
const { actor: legacyRef } = counter;
host.requireActor('counter');
host['getActor']('counter');
host.nodes.local?.requireActor('counter');
host.nodes.local?.getActor('counter');
declare const served: import('@actor-web/runtime/node').ServedNode<typeof topology>;
served.actors.counter.get();
served.getActor('counter');
served.requireActor('counter');
await host.stop();`;

  const options = readLocalRuntimeCheckOptions(repo);
  const compilerHost = ts.createCompilerHost(options);
  const getSourceFile = compilerHost.getSourceFile;
  compilerHost.getSourceFile = (name, ...args) =>
    name === fixtureFile
      ? ts.createSourceFile(name, fixture, ts.ScriptTarget.Latest, true)
      : getSourceFile(name, ...args);
  const program = ts.createProgram([fixtureFile, runtimeFile], options, compilerHost);

  assert.deepEqual(
    findLocalRuntimeActorAccess(program, [fixtureFile], runtimeFile).map(({ line, message }) => ({
      line,
      message,
    })),
    [
      ...[15, 16, 17].map((line) => ({
        line,
        message: 'Use runtime.actors["counter"] instead of the deprecated top-level alias.',
      })),
      ...[19, 20].map((line) => ({
        line,
        message: 'Use the runtime.actors handle directly instead of the deprecated .actor() alias.',
      })),
      {
        line: 21,
        message: 'Use runtime.actors instead of the deprecated requireActor lookup.',
      },
      {
        line: 22,
        message: 'Use runtime.actors instead of the deprecated getActor lookup.',
      },
      {
        line: 23,
        message: 'Use node.actors[key].require() instead of the deprecated requireActor lookup.',
      },
      ...[24, 27].map((line) => ({
        line,
        message: 'Use node.actors[key].get() instead of the deprecated getActor lookup.',
      })),
      {
        line: 28,
        message: 'Use node.actors[key].require() instead of the deprecated requireActor lookup.',
      },
    ]
  );
});
