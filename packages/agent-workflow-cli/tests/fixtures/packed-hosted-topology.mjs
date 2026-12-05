import { createAgentLoopBehavior, LLM_TOOL_NAME } from '@actor-web/agent/loop';
import { actor, defineTopology, node } from '@actor-web/runtime/topology';

export default defineTopology({
  nodes: { local: node('local') },
  actors: {
    agent: actor({
      id: 'agent',
      node: 'local',
      behavior: createAgentLoopBehavior({ system: 'Respond to the fixture.' }),
      tools: [LLM_TOOL_NAME],
    }),
  },
});
