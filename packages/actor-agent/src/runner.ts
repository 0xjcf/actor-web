import { createAgent as createHostedAgent } from './hosted-agent.js';

export * from './hosted-agent.js';

/** @deprecated Import `createAgent` from `@actor-web/agent` instead. */
export const createAgent = createHostedAgent;
