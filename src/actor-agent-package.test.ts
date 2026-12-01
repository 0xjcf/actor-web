import { describe, expect, it } from 'vitest';
import * as agent from '../packages/actor-agent/src/index.js';

describe('@actor-web/agent package surface', () => {
  it('exports the hosted factory, llm registry and lower-level behavior', () => {
    expect(agent.createAgent).toBeTypeOf('function');
    expect(agent.LLM_TOOL_NAME).toBe('llm');
    expect(agent.createActorAgentToolRegistry).toBe(agent.createLlmToolRegistry);
    expect(agent.createAgentLoopBehavior).toBeTypeOf('function');
  });
});
