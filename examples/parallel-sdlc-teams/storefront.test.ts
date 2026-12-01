// @vitest-environment node
import { expect, it } from 'vitest';
import { ok } from './definitions.js';
import { allocateDemoTeams, publishDemoDefinitions, runDemoTeams } from './scenario.js';
import { releaseInstructions, tickets } from './storefront.js';
import { bindingOf, type ReviewTask } from './storefront-host-contract.js';
import { startTeams } from './teams.js';

it.each(['complete', 'broken', 'hold', 'unsupported approval'] as const)(
  'uses one team lifecycle and enforces storefront evidence (%s)',
  async (mode) => {
    const requests: ReviewTask[] = [];
    const app = await startTeams({
      storefront: {
        onlyDoubleClick: mode === 'hold' || mode === 'unsupported approval',
        review: async (task) => {
          requests.push(task);
          const hold = mode === 'hold' && task.taskId === 'checkout';
          return ok({
            ...bindingOf(task),
            decision: hold ? 'hold' : 'approve',
            citations: task.checks.map(({ id }) => id),
            reason: hold ? 'Lost confirmation retry was not exercised.' : 'Covered by receipts.',
            model: 'test-double',
            callId: 'test-call',
            elapsedMs: 1,
          });
        },
      },
    });
    try {
      const baseline = (await app.system.listActors()).sort();
      const teams = await allocateDemoTeams(
        app,
        publishDemoDefinitions(app.registry, releaseInstructions),
        tickets
      );
      const [checkout, profile] = await runDemoTeams(app, teams, mode === 'broken');
      expect(profile).toMatchObject({
        status: 'fulfilled',
        value: {
          ok: true,
          value: {
            stages: [
              { role: 'plan' },
              { role: 'build' },
              { role: 'test' },
              { role: 'review' },
              { role: 'document' },
            ],
          },
        },
      });
      const peer = requests.find((r) => r.taskId === 'profile');
      expect(peer).not.toHaveProperty('candidate');
      expect(peer?.checks).toMatchObject([
        {
          id: 'out-of-order-save',
          observations: expect.stringContaining('Final screen: Alex Rivera; status: saved'),
        },
      ]);
      const order = requests.filter((r) => r.taskId === 'checkout');
      if (mode === 'broken') {
        expect(order).toEqual([]);
        expect(checkout).toMatchObject({
          status: 'fulfilled',
          value: { ok: false, reason: expect.stringContaining('Stored orders: 2') },
        });
      } else {
        expect(order).toHaveLength(1);
        expect(order[0].candidate).toContain('submission');
        expect(order[0].checks[0].observations).toContain('req-1 / basket-7, req-1 / basket-7');
        if (mode === 'complete') {
          expect(order[0].checks[1].observations).toContain('req-1 / basket-7, req-2 / basket-7');
          expect(order[0].checks[1]).toMatchObject({
            id: 'lost-confirmation-retry',
            observations: expect.stringContaining('Stored orders: 1'),
          });
          expect(checkout).toMatchObject({ status: 'fulfilled', value: { ok: true } });
        } else {
          expect(order[0].checks.map((check) => check.id)).toEqual(['double-click']);
          expect(checkout).toMatchObject({
            status: 'fulfilled',
            value: {
              ok: false,
              reason:
                mode === 'hold' ? 'REVIEW_HELD' : expect.stringContaining('Approval requires'),
            },
          });
        }
      }
      expect((await app.system.listActors()).sort()).toEqual(baseline);
    } finally {
      await app.stop();
    }
  }
);
