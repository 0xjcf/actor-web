import { createAgent } from '@actor-web/agent';
import { createLabsMesh } from '@actor-web/labs-mesh';
import { createActorSystem, defineBehavior } from '@actor-web/runtime';

export async function runEmbedded() {
  const mesh = createLabsMesh({ localNode: 'worker' });
  const system = createActorSystem({ nodeAddress: mesh.localNode });
  await system.start();
  try {
    const reader = await system.spawn(
      defineBehavior().on({ READ: () => ({ reply: mesh.localNode }) }),
      { id: 'mesh-location' }
    );
    return await reader.ask({ type: 'READ' });
  } finally {
    await system.stop();
  }
}

export function runAssignment() {
  const reviewer = createAgent({
    spec: { purpose: 'review', systemPrompt: 'Review one item.', tools: [], parse: String },
    provider: () => ({ ok: true, value: { message: { role: 'assistant', content: 'reviewed' } } }),
    grants: [],
    limits: {
      runTimeoutMs: 2000,
      askTimeoutMs: 1000,
      providerTimeoutMs: 500,
      toolTimeoutMs: 500,
      maxToolCallsPerBatch: 1,
      maxModelTurns: 1,
      maxToolAttempts: 0,
      maxPayloadBytes: 4096,
    },
  });
  return reviewer.run({ id: 'packed', signal: new AbortController().signal });
}
