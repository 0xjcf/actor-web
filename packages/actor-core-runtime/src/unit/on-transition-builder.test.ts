import { describe, expect, it } from 'vitest';
import { setup } from 'xstate';
import { createActorSystem } from '../actor-system-impl.js';
import { defineBehavior, defineFSM } from '../unified-actor-builder.js';

type ShipmentCommand =
  | { type: 'CREATE_SHIPMENT'; shipmentId: string }
  | { type: 'MARK_DELIVERED'; shipmentId: string }
  | { type: 'GET_STATUS' };

interface ShipmentContext {
  shipmentId: string | null;
}

const shipmentMachine = setup({
  types: {
    context: {} as ShipmentContext,
    events: {} as ShipmentCommand,
  },
}).createMachine({
  id: 'shipment',
  initial: 'idle',
  context: {
    shipmentId: null,
  },
  states: {
    idle: {
      on: {
        CREATE_SHIPMENT: {
          target: 'created',
        },
      },
    },
    created: {
      on: {
        MARK_DELIVERED: {
          target: 'delivered',
        },
      },
    },
    delivered: {},
  },
});

describe('defineBehavior().onTransition', () => {
  it('requires a machine or FSM constraint map', () => {
    expect(() =>
      defineBehavior<ShipmentCommand>().onTransition({
        CREATE_SHIPMENT: () => ({ reply: 'created' }),
      })
    ).toThrow('onTransition(...) requires withMachine(...) or withFSM(...)');
  });

  it('dispatches typed transition handlers through the attached XState machine', async () => {
    const behavior = defineBehavior<ShipmentCommand>()
      .withMachine(shipmentMachine)
      .onTransition({
        CREATE_SHIPMENT: (params) => {
          const { message } = params;
          expect(Object.keys(params).sort()).toEqual(['context', 'message']);
          expect(message.shipmentId).toBe('shipment-1');
          return {
            reply: {
              shipmentId: message.shipmentId,
            },
          };
        },
      })
      .build();

    const system = createActorSystem({ nodeAddress: 'test-node' });
    await system.start();
    try {
      const actor = await system.spawn(behavior, { id: 'shipment' });

      await expect(
        actor.ask({
          type: 'CREATE_SHIPMENT',
          shipmentId: 'shipment-1',
        })
      ).resolves.toEqual({
        shipmentId: 'shipment-1',
      });
      expect(actor.getSnapshot().matches('created')).toBe(true);
    } finally {
      await system.stop();
    }
  });

  it('returns invalid transition values before running handler side effects', async () => {
    let handled = false;
    const behavior = defineBehavior<ShipmentCommand>()
      .withMachine(shipmentMachine)
      .onTransition({
        MARK_DELIVERED: () => {
          handled = true;
          return { reply: 'delivered' };
        },
      })
      .build();

    const system = createActorSystem({ nodeAddress: 'test-node' });
    await system.start();
    try {
      const actor = await system.spawn(behavior, { id: 'shipment' });

      await expect(
        actor.ask({
          type: 'MARK_DELIVERED',
          shipmentId: 'shipment-1',
        })
      ).resolves.toEqual({
        ok: false,
        error: {
          code: 'INVALID_TRANSITION',
          messageType: 'MARK_DELIVERED',
          state: 'idle',
          allowedTransitions: [],
        },
      });
      expect(handled).toBe(false);
    } finally {
      await system.stop();
    }
  });

  it('falls back to onMessage for messages without transition handlers', async () => {
    const behavior = defineBehavior<ShipmentCommand>()
      .withMachine(shipmentMachine)
      .onMessage((params) => {
        const { message, context } = params;
        expect(Object.keys(params).sort()).toEqual(['context', 'message']);
        if (message.type === 'GET_STATUS') {
          expect(context).toEqual({ shipmentId: null });
          return { reply: context };
        }

        return undefined;
      })
      .onTransition({
        CREATE_SHIPMENT: () => ({ reply: 'created' }),
      })
      .build();

    const system = createActorSystem({ nodeAddress: 'test-node' });
    await system.start();
    try {
      const actor = await system.spawn(behavior, { id: 'shipment' });

      await expect(
        actor.ask({
          type: 'CREATE_SHIPMENT',
          shipmentId: 'shipment-1',
        })
      ).resolves.toBe('created');
      await expect(actor.ask({ type: 'GET_STATUS' })).resolves.toEqual({ shipmentId: null });
      expect(actor.getSnapshot().matches('created')).toBe(true);
    } finally {
      await system.stop();
    }
  });

  it('supports lightweight Actor-Web FSM constraint maps', async () => {
    const shipmentFSM = defineFSM<ShipmentCommand, ShipmentContext, 'idle' | 'created'>({
      initial: 'idle',
      states: {
        idle: {
          on: {
            CREATE_SHIPMENT: 'created',
          },
        },
        created: {
          on: {},
        },
      },
    });
    const initialContext: ShipmentContext = { shipmentId: null };
    const behavior = defineBehavior<ShipmentCommand>()
      .withContext(initialContext)
      .withFSM(shipmentFSM)
      .onTransition({
        CREATE_SHIPMENT: ({ message, context }) => ({
          context: {
            ...context,
            shipmentId: message.shipmentId,
          },
          reply: {
            ok: true,
            shipmentId: message.shipmentId,
          },
        }),
      })
      .build();

    const system = createActorSystem({ nodeAddress: 'test-node' });
    await system.start();
    try {
      const actor = await system.spawn(behavior, { id: 'shipment' });

      await expect(
        actor.ask({
          type: 'CREATE_SHIPMENT',
          shipmentId: 'shipment-1',
        })
      ).resolves.toEqual({
        ok: true,
        shipmentId: 'shipment-1',
      });
      await expect(
        actor.ask({
          type: 'CREATE_SHIPMENT',
          shipmentId: 'shipment-2',
        })
      ).resolves.toEqual({
        ok: false,
        error: {
          code: 'INVALID_TRANSITION',
          messageType: 'CREATE_SHIPMENT',
          state: 'created',
          allowedTransitions: [],
        },
      });
      expect(actor.getSnapshot().context).toEqual({ shipmentId: 'shipment-1' });
    } finally {
      await system.stop();
    }
  });

  it('does not allow XState and FSM constraints on the same actor', () => {
    const shipmentFSM = defineFSM<ShipmentCommand, ShipmentContext, 'idle'>({
      initial: 'idle',
      states: {
        idle: {
          on: {},
        },
      },
    });

    expect(() =>
      defineBehavior<ShipmentCommand>().withMachine(shipmentMachine).withFSM(shipmentFSM)
    ).toThrow('withMachine(...) and withFSM(...) cannot be used together.');

    expect(() =>
      defineBehavior<ShipmentCommand>()
        .withContext({ shipmentId: null })
        .withFSM(shipmentFSM)
        .withMachine(shipmentMachine)
    ).toThrow('withMachine(...) and withFSM(...) cannot be used together.');
  });
});

describe('defineBehavior() default machine/FSM behaviors (no handlers)', () => {
  it('builds a machine-backed actor with no handlers: transitions and resolves ask with the snapshot', async () => {
    const behavior = defineBehavior<ShipmentCommand>().withMachine(shipmentMachine).build();

    const system = createActorSystem({ nodeAddress: 'test-node' });
    await system.start();
    try {
      const actor = await system.spawn(behavior, { id: 'shipment' });

      await expect(
        actor.ask({ type: 'CREATE_SHIPMENT', shipmentId: 'shipment-1' })
      ).resolves.toEqual({ value: 'created', context: { shipmentId: null } });
      expect(actor.getSnapshot().matches('created')).toBe(true);
    } finally {
      await system.stop();
    }
  });

  it('rejects illegal transitions for a no-handler machine actor', async () => {
    const behavior = defineBehavior<ShipmentCommand>().withMachine(shipmentMachine).build();

    const system = createActorSystem({ nodeAddress: 'test-node' });
    await system.start();
    try {
      const actor = await system.spawn(behavior, { id: 'shipment' });

      await expect(
        actor.ask({ type: 'MARK_DELIVERED', shipmentId: 'shipment-1' })
      ).resolves.toEqual({
        ok: false,
        error: {
          code: 'INVALID_TRANSITION',
          messageType: 'MARK_DELIVERED',
          state: 'idle',
          allowedTransitions: [],
        },
      });
    } finally {
      await system.stop();
    }
  });

  it('builds an FSM-backed actor with no handlers: transitions and resolves ask with the snapshot', async () => {
    const shipmentFSM = defineFSM<ShipmentCommand, ShipmentContext, 'idle' | 'created'>({
      initial: 'idle',
      states: {
        idle: { on: { CREATE_SHIPMENT: 'created' } },
        created: { on: {} },
      },
    });
    const behavior = defineBehavior<ShipmentCommand>()
      .withContext({ shipmentId: null })
      .withFSM(shipmentFSM)
      .build();

    const system = createActorSystem({ nodeAddress: 'test-node' });
    await system.start();
    try {
      const actor = await system.spawn(behavior, { id: 'shipment' });

      await expect(
        actor.ask({ type: 'CREATE_SHIPMENT', shipmentId: 'shipment-1' })
      ).resolves.toEqual({ value: 'created', context: { shipmentId: null } });

      await expect(
        actor.ask({ type: 'CREATE_SHIPMENT', shipmentId: 'shipment-2' })
      ).resolves.toEqual({
        ok: false,
        error: {
          code: 'INVALID_TRANSITION',
          messageType: 'CREATE_SHIPMENT',
          state: 'created',
          allowedTransitions: [],
        },
      });
    } finally {
      await system.stop();
    }
  });

  it('applies the default for events without an explicit onTransition handler', async () => {
    const behavior = defineBehavior<ShipmentCommand>()
      .withMachine(shipmentMachine)
      .onTransition({
        MARK_DELIVERED: () => ({
          reply: { delivered: true },
        }),
      })
      .build();

    const system = createActorSystem({ nodeAddress: 'test-node' });
    await system.start();
    try {
      const actor = await system.spawn(behavior, { id: 'shipment' });

      // CREATE_SHIPMENT has no explicit handler -> default transition + snapshot reply.
      await expect(
        actor.ask({ type: 'CREATE_SHIPMENT', shipmentId: 'shipment-1' })
      ).resolves.toEqual({ value: 'created', context: { shipmentId: null } });

      // MARK_DELIVERED has an explicit handler.
      await expect(
        actor.ask({ type: 'MARK_DELIVERED', shipmentId: 'shipment-1' })
      ).resolves.toEqual({ delivered: true });
      expect(actor.getSnapshot().matches('delivered')).toBe(true);
    } finally {
      await system.stop();
    }
  });

  it('still requires a handler when no machine/FSM is attached', () => {
    expect(() => defineBehavior<ShipmentCommand>().build()).toThrow('A handler is required');
  });
});
