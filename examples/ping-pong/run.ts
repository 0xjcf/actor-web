import { createActorSystem, defineBehavior } from '@actor-web/runtime/browser';

const pingBehavior = defineBehavior<{ type: 'START' }>().on({
  START: () => ({ reply: { type: 'PING' } as const }),
});

const pongBehavior = defineBehavior<{ type: 'PING' }>().on({
  PING: () => ({ reply: 'PONG' as const }),
});

export interface PingPongStep {
  readonly from: 'Host' | 'Ping' | 'Pong';
  readonly to: 'Host' | 'Ping' | 'Pong';
  readonly message: string;
  readonly operation: string;
}

export async function runPingPong(observe: (step: PingPongStep) => void): Promise<void> {
  const system = createActorSystem({ nodeAddress: 'ping-pong' });
  try {
    await system.start();
    const ping = await system.spawn(pingBehavior, { id: 'ping' });
    const pong = await system.spawn(pongBehavior, { id: 'pong' });

    const startMessage = { type: 'START' } as const;
    observe({
      from: 'Host',
      to: 'Ping',
      message: startMessage.type,
      operation: `await ping.ask({ type: '${startMessage.type}' })`,
    });
    const pingReply = await ping.ask(startMessage);
    observe({
      from: 'Ping',
      to: 'Host',
      message: pingReply.type,
      operation: "reply: { type: 'PING' }",
    });

    observe({
      from: 'Host',
      to: 'Pong',
      message: pingReply.type,
      operation: `await pong.ask({ type: '${pingReply.type}' })`,
    });
    const reply = await pong.ask(pingReply);
    observe({ from: 'Pong', to: 'Host', message: reply, operation: "reply: 'PONG'" });
  } finally {
    await system.stop();
  }
}
