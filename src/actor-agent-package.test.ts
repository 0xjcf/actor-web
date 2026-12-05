import { describe, expect, it } from 'vitest';
import * as agent from '../packages/actor-agent/src/index.js';
import * as loop from '../packages/actor-agent/src/loop.js';
import * as portable from '../packages/actor-agent/src/portable.js';
import * as runner from '../packages/actor-agent/src/runner.js';

describe('@actor-web/agent package surface', () => {
  it('exposes each factory at one supported entry', () => {
    expect(agent.createAgent).toBeTypeOf('function');
    expect(portable.bindAgentSpec).toBeTypeOf('function');
    expect(runner.createAgentRunner).toBeTypeOf('function');
    expect(loop.LLM_TOOL_NAME).toBe('llm');
    expect(loop.createAgentLoopBehavior).toBeTypeOf('function');
    expect(loop.createLlmToolRegistry).toBeTypeOf('function');
    expect(agent).not.toHaveProperty('createAgentLoopBehavior');
    expect(agent).not.toHaveProperty('createLlmToolRegistry');
    expect(loop).not.toHaveProperty('createActorAgentToolRegistry');
    expect(portable).not.toHaveProperty('createAgent');
    expect(runner).not.toHaveProperty('createAgent');
  });
});
