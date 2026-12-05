import { expect, test } from 'vitest';
import { type PingPongStep, runPingPong } from './run.js';

test('each local run routes the actual replies back through the host', async () => {
  const collect = async () => {
    const steps: PingPongStep[] = [];
    await runPingPong((step) => steps.push(step));
    return steps;
  };

  const expected = [
    { from: 'Host', to: 'Ping', message: 'START', operation: "await ping.ask({ type: 'START' })" },
    { from: 'Ping', to: 'Host', message: 'PING', operation: "reply: { type: 'PING' }" },
    { from: 'Host', to: 'Pong', message: 'PING', operation: "await pong.ask({ type: 'PING' })" },
    { from: 'Pong', to: 'Host', message: 'PONG', operation: "reply: 'PONG'" },
  ];
  const [first, second] = await Promise.all([collect(), collect()]);
  expect(first).toEqual(expected);
  expect(second).toEqual(expected);
});
