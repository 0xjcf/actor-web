import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

// Evaluate the published portable entry in isolation: no runtime, no Zod, and no workspace aliases.
const isolated = await mkdtemp(join(tmpdir(), 'agent-portable-'));
try {
  await cp(new URL('../package.json', import.meta.url), join(isolated, 'package.json'));
  await cp(new URL('../dist/', import.meta.url), join(isolated, 'dist'), { recursive: true });
  await cp(new URL('./portable-smoke.mjs', import.meta.url), join(isolated, 'portable-smoke.mjs'));
  await import(pathToFileURL(join(isolated, 'portable-smoke.mjs')).href);
} finally {
  await rm(isolated, { recursive: true, force: true });
}

const require = createRequire(import.meta.url);
for (const entry of [await import('@actor-web/agent/loop'), require('@actor-web/agent/loop')]) {
  assert.deepEqual(Object.keys(entry).sort(), [
    'LLM_TOOL_NAME',
    'createAgentLoopBehavior',
    'createLlmToolRegistry',
  ]);
  assert.equal(entry.LLM_TOOL_NAME, 'llm');
  const message = { role: 'assistant', content: 'checked' };
  const tools = entry.createLlmToolRegistry({ llm: () => ({ ok: true, value: { message } }) });
  assert.deepEqual(
    await tools.llm(
      { messages: [{ role: 'user', content: 'check' }], tools: [] },
      { signal: new AbortController().signal, actorId: 'fixture', nodeAddress: 'local' }
    ),
    { ok: true, value: { message } }
  );
}

for (const entry of [
  await import('@actor-web/agent/terminal'),
  require('@actor-web/agent/terminal'),
]) {
  assert.equal(typeof entry.formatTerminalTraceEvent, 'function');
  assert.equal(typeof entry.createTerminalTraceReporter(), 'function');
}
for (const entry of [await import('@actor-web/agent'), require('@actor-web/agent')]) {
  assert.equal(entry.AGENT_TRACE_SCHEMA_VERSION, 1);
  const summary = {
    runId: 'fixture',
    completeness: { status: 'incomplete', reasons: ['byte-limit'] },
    deliveryFailures: 0,
    metrics: { modelCalls: 1, toolCalls: 0, usage: null },
  };
  assert.deepEqual(JSON.parse(entry.serializeAgentTraceJsonl({ ...summary, events: [] })), {
    type: 'agent.trace.summary',
    schemaVersion: 1,
    ...summary,
  });
}
for (const [portable, codec] of [
  [await import('@actor-web/agent/portable'), await import('@actor-web/agent/zod')],
  [require('@actor-web/agent/portable'), require('@actor-web/agent/zod')],
]) {
  const agent = portable.bindAgentSpec(
    { run: async ({ task }) => JSON.stringify({ id: task.id }) },
    {
      purpose: 'test',
      systemPrompt: 'Inspect one item.',
      tools: [],
      output: codec.structured(z.strictObject({ id: z.string() })),
    }
  );
  assert.deepEqual(await agent.run({ id: 'item', signal: new AbortController().signal }), {
    id: 'item',
  });
}
