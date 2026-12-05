import { createAgent } from '@actor-web/agent';
import { LLM_TOOL_NAME } from '@actor-web/agent/loop';
import { createAgentRunner } from '@actor-web/agent/runner';
import { smoke } from './runner-smoke.mjs';

// Start from module evaluation, before a bundler's trailing initializers can run.
export const toolName = LLM_TOOL_NAME;
export const execution = await smoke(createAgentRunner, createAgent, {}, 'runner');
