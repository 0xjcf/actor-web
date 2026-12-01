import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as esm from '@actor-web/agent/portable';

const require = createRequire(import.meta.url);
const spec = {
  purpose: 'length',
  systemPrompt: 'Read one item.',
  tools: [],
  parse: (text) => text.length,
};
const runner = { run: async ({ task }) => task.text };
for (const portable of [esm, require('@actor-web/agent/portable')]) {
  assert.equal(portable.createAgent, portable.bindAgentSpec);
  for (const bind of [portable.bindAgentSpec, portable.createAgent]) {
    const agent = bind(runner, spec);
    assert.equal(await agent.run({ text: 'sample', signal: new AbortController().signal }), 6);
  }
}
