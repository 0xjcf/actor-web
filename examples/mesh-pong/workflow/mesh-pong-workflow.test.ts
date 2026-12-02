import { describe, expect, it } from 'vitest';
import { startMeshPongLocal } from '../modes/local';
import type { PongMatchRosterHandoff, PongShellMatchMode } from '../pong-contract';
import {
  createInitialPongRoom,
  type PongRoomCommand,
  type PongRoomState,
  reducePongRoom,
} from '../pong-room-contract';
import { pong } from '../pong-topology';
import { renderLobbyScreen } from '../ui/screens/lobby-screen';
import { renderTableScreen } from '../ui/screens/table-screen';
import {
  createInitialMeshPongWorkflow,
  projectMeshPongWorkflow,
  reduceMeshPongWorkflow,
} from './mesh-pong-workflow-core';
import {
  createMeshPongWorkflowRuntime,
  createMeshPongWorkflowSource,
} from './mesh-pong-workflow-source';

function createRoom(): PongRoomState {
  const initial = createInitialPongRoom('room-1');
  return reducePongRoom(initial, {
    type: 'CREATE_ROOM',
    requestSessionId: 'tab-a',
    expectedRevision: 0,
    code: 'PONG42',
  }).state;
}

const humanVsPlanner = {
  playerCount: 1,
  controllers: { left: 'human', right: 'planner' },
} as const satisfies PongShellMatchMode;

function prepareReadyRoom(): PongRoomState {
  let room = createRoom();
  for (const command of [
    {
      type: 'JOIN_ROOM' as const,
      requestSessionId: 'tab-b',
      expectedRevision: room.revision,
    },
    {
      type: 'CLAIM_SEAT' as const,
      requestSessionId: 'tab-a',
      expectedRevision: room.revision + 1,
      side: 'left' as const,
    },
    {
      type: 'CLAIM_SEAT' as const,
      requestSessionId: 'tab-b',
      expectedRevision: room.revision + 2,
      side: 'right' as const,
    },
    {
      type: 'SET_READY' as const,
      requestSessionId: 'tab-a',
      expectedRevision: room.revision + 3,
      ready: true,
    },
    {
      type: 'SET_READY' as const,
      requestSessionId: 'tab-b',
      expectedRevision: room.revision + 4,
      ready: true,
    },
  ]) {
    room = reducePongRoom(room, command).state;
  }
  return room;
}

describe('Mesh Pong room aggregate', () => {
  it('keeps an occupied automated seat with its human owner, even when disconnected', () => {
    const ready = prepareReadyRoom();
    const disconnected = reducePongRoom(ready, {
      type: 'LEAVE_ROOM',
      requestSessionId: 'tab-b',
      expectedRevision: ready.revision,
    }).state;
    for (const room of [ready, disconnected]) {
      const start = reducePongRoom(room, {
        type: 'BEGIN_MATCH',
        requestSessionId: 'tab-a',
        expectedRevision: room.revision,
        mode: humanVsPlanner,
      });
      expect(start.result).toMatchObject({ ok: false, reason: 'seat-taken', side: 'right' });
      expect(start.state).toMatchObject({
        phase: 'open',
        revision: room.revision,
        members: room.members,
      });
      expect(start.events.every(({ type }) => type !== 'MATCH_ROSTER_READY')).toBe(true);
      const workflow = reduceMeshPongWorkflow(createInitialMeshPongWorkflow('tab-a'), {
        type: 'ROOM_PROJECTED',
        room,
      });
      expect(projectMeshPongWorkflow(workflow, humanVsPlanner)).toMatchObject({
        canStart: false,
        blockedSide: 'right',
        startBlocker: 'seat-taken',
      });
    }
  });

  it('enforces revision, seat, readiness, and authority invariants as data', () => {
    const room = createRoom();

    expect(
      reducePongRoom(room, {
        type: 'CLAIM_SEAT',
        requestSessionId: 'tab-b',
        expectedRevision: room.revision,
        side: 'left',
      }).result
    ).toMatchObject({ ok: false, reason: 'not-member' });

    expect(
      reducePongRoom(room, {
        type: 'JOIN_ROOM',
        requestSessionId: 'tab-b',
        expectedRevision: 0,
      }).result
    ).toMatchObject({
      ok: false,
      reason: 'stale-revision',
      expectedRevision: 0,
      actualRevision: 1,
    });

    const readyRoom = prepareReadyRoom();
    expect(
      reducePongRoom(readyRoom, {
        type: 'BEGIN_MATCH',
        requestSessionId: 'tab-b',
        expectedRevision: readyRoom.revision,
      }).result
    ).toMatchObject({ ok: false, reason: 'not-host' });

    const started = reducePongRoom(readyRoom, {
      type: 'BEGIN_MATCH',
      requestSessionId: 'tab-a',
      expectedRevision: readyRoom.revision,
    });
    expect(started.result).toMatchObject({ ok: true });
    expect((started.result as { readonly roster: PongMatchRosterHandoff }).roster).toEqual({
      roomId: 'room-1',
      authoritySessionId: 'tab-a',
      roomRevision: readyRoom.revision + 1,
      controllers: [
        { sessionId: 'tab-a', side: 'left', controller: 'human', ready: true },
        { sessionId: 'tab-b', side: 'right', controller: 'human', ready: true },
      ],
    });
  });

  it('hydrates a reconnecting member without changing its seat', () => {
    const readyRoom = prepareReadyRoom();
    const left = reducePongRoom(readyRoom, {
      type: 'LEAVE_ROOM',
      requestSessionId: 'tab-a',
      expectedRevision: readyRoom.revision,
    }).state;
    const rejoined = reducePongRoom(left, {
      type: 'JOIN_ROOM',
      requestSessionId: 'tab-a',
      expectedRevision: left.revision,
    });

    expect(rejoined.result).toMatchObject({ ok: true });
    expect(rejoined.state.members.find((member) => member.sessionId === 'tab-a')).toMatchObject({
      connected: true,
      side: 'left',
      ready: false,
    });
  });

  it('rejects every pre-match mutation from a disconnected member', () => {
    const readyRoom = prepareReadyRoom();
    const disconnectedRoom = reducePongRoom(readyRoom, {
      type: 'LEAVE_ROOM',
      requestSessionId: 'tab-a',
      expectedRevision: readyRoom.revision,
    }).state;
    const commands: readonly PongRoomCommand[] = [
      {
        type: 'CLAIM_SEAT',
        requestSessionId: 'tab-a',
        expectedRevision: disconnectedRoom.revision,
        side: 'left',
      },
      {
        type: 'RELEASE_SEAT',
        requestSessionId: 'tab-a',
        expectedRevision: disconnectedRoom.revision,
      },
      {
        type: 'SET_CONTROLLER',
        requestSessionId: 'tab-a',
        expectedRevision: disconnectedRoom.revision,
        controller: 'mlx',
      },
      {
        type: 'BEGIN_MATCH',
        requestSessionId: 'tab-a',
        expectedRevision: disconnectedRoom.revision,
      },
    ];

    for (const command of commands) {
      expect(reducePongRoom(disconnectedRoom, command).result).toMatchObject({
        ok: false,
        reason: 'not-member',
      });
    }
  });
});

describe('Mesh Pong workflow projection', () => {
  it('derives Lobby, Table, Match, and Result only from facts', () => {
    let workflow = createInitialMeshPongWorkflow('tab-a');
    expect(projectMeshPongWorkflow(workflow).screen).toBe('lobby');

    workflow = reduceMeshPongWorkflow(workflow, { type: 'ROOM_PROJECTED', room: createRoom() });
    expect(projectMeshPongWorkflow(workflow).screen).toBe('table');

    workflow = reduceMeshPongWorkflow(workflow, {
      type: 'MATCH_PROJECTED',
      match: { phase: 'running', generation: 1, winner: null },
    });
    expect(projectMeshPongWorkflow(workflow).screen).toBe('match');

    workflow = reduceMeshPongWorkflow(workflow, {
      type: 'MATCH_PROJECTED',
      match: { phase: 'finished', generation: 1, winner: 'left' },
    });
    expect(projectMeshPongWorkflow(workflow)).toMatchObject({
      screen: 'result',
      winner: 'left',
    });
  });

  it('withholds start authority until the Room actor projects a canonical host', () => {
    const room = { ...prepareReadyRoom(), hostSessionId: null };
    const workflow = reduceMeshPongWorkflow(createInitialMeshPongWorkflow('tab-b'), {
      type: 'ROOM_PROJECTED',
      room,
    });

    expect(projectMeshPongWorkflow(workflow)).toMatchObject({
      screen: 'table',
      isHost: false,
      canStart: false,
    });
  });

  it('clears a prior rejection when a new Room projection has none', () => {
    const rejected = reduceMeshPongWorkflow(createInitialMeshPongWorkflow('tab-a'), {
      type: 'COMMAND_REJECTED',
      rejection: { reason: 'not-host', requestSessionId: 'tab-a' },
    });

    expect(
      reduceMeshPongWorkflow(rejected, { type: 'ROOM_PROJECTED', room: createRoom() }).rejection
    ).toBeNull();
  });
});

describe('Mesh Pong Ignite headless workflow', () => {
  it('starts one ready local human and a right planner while retaining the human as authority', async () => {
    const runtime = await startMeshPongLocal();
    try {
      const server = runtime.nodes.server;
      if (!server) throw new Error('Expected Mesh Pong local server node.');
      const room = await server.system.lookup(pong.actors.room.address);
      const matchCoordinator = await server.system.lookup(pong.actors.matchCoordinator.address);
      if (!room || !matchCoordinator) throw new Error('Expected both Pong authorities.');
      const actors = { room, matchCoordinator };
      const host = createMeshPongWorkflowSource({ sessionId: 'tab-a', actors });
      const guest = createMeshPongWorkflowSource({ sessionId: 'tab-b', actors });
      try {
        await host.send({ type: 'CREATE_ROOM', code: 'PONG42' });
        await host.send({ type: 'CLAIM_SEAT', side: 'left' });
        await guest.send({ type: 'JOIN_ROOM' });
        const beginSolo = { type: 'BEGIN_MATCH', mode: humanVsPlanner } as const;
        expect(host.snapshot().can?.(beginSolo)).toBe(false);
        await host.send({ type: 'SET_READY', ready: true });
        expect(host.snapshot().can?.({ type: 'BEGIN_MATCH' })).toBe(false);
        expect(host.snapshot().can?.(beginSolo)).toBe(true);
        const view = projectMeshPongWorkflow(host.snapshot().context, humanVsPlanner);
        expect(view).toMatchObject({ readiness: '1 / 1', canStart: true });
        const table = document.createElement('div');
        renderTableScreen(table, view);
        expect(table.querySelector('[data-seat="right"]')?.textContent).toContain('planner');
        expect(await guest.send(beginSolo)).toMatchObject({
          ok: false,
          reason: 'not-host',
        });

        const human = {
          sessionId: 'tab-a',
          side: 'left',
          controller: 'human',
          ready: true,
        } as const;
        const synced = await matchCoordinator.ask({
          type: 'SYNC_SESSION',
          requestSessionId: 'tab-a',
          session: human,
        });
        expect(synced).toMatchObject({ ok: true });
        const beginning = await host.send(beginSolo);
        if (!('ok' in beginning) || !beginning.ok || !beginning.roster) {
          throw new Error('Expected the Room to admit the selected roster.');
        }
        const planner = {
          sessionId: 'planner-right',
          side: 'right',
          controller: 'mlx',
          ready: true,
        };
        expect(beginning.roster.controllers).toEqual([human, planner]);
        expect(beginning.room.members.some(({ sessionId }) => sessionId === 'planner-right')).toBe(
          false
        );

        const command = {
          type: 'START_MATCH',
          requestSessionId: 'tab-a',
          expectedGeneration: 0,
          mode: humanVsPlanner,
          roster: beginning.roster,
        } as const;
        const intruder = {
          sessionId: 'tab-b',
          side: 'right',
          ready: true,
          controller: 'human',
        } as const;
        await matchCoordinator.ask({
          type: 'SYNC_SESSION',
          requestSessionId: 'tab-b',
          session: intruder,
        });
        expect(await matchCoordinator.ask(command)).toMatchObject({
          ok: false,
          reason: 'side-already-claimed',
          side: 'right',
          ownerSessionId: 'tab-b',
        });
        expect(await matchCoordinator.ask({ type: 'GET_MATCH' })).toMatchObject({
          phase: 'lobby',
          sessions: [human, intruder],
        });
        await matchCoordinator.ask({
          type: 'REMOVE_SESSION',
          requestSessionId: 'tab-b',
          sessionId: 'tab-b',
        });
        expect(await matchCoordinator.ask(command)).toMatchObject({
          ok: true,
          match: {
            phase: 'running',
            authoritySessionId: 'tab-a',
            mode: humanVsPlanner,
            controllers: [human, planner],
          },
        });
        expect(projectMeshPongWorkflow(await host.refresh(), humanVsPlanner).screen).toBe('match');
      } finally {
        host.close();
        guest.close();
      }
    } finally {
      await runtime.stop();
    }
  });

  it('composes two independent sessions over the same Room and MatchCoordinator actors', async () => {
    const started = await startMeshPongLocal();
    try {
      const server = started.nodes.server;
      if (!server) {
        throw new Error('Expected Mesh Pong local server node.');
      }
      const room = await server.system.lookup(pong.actors.room.address);
      const matchCoordinator = await server.system.lookup(pong.actors.matchCoordinator.address);
      if (!room || !matchCoordinator) {
        throw new Error('Expected canonical Mesh Pong Room and MatchCoordinator actors.');
      }
      const actors = { room, matchCoordinator };
      const sourceA = createMeshPongWorkflowSource({ sessionId: 'tab-a', actors });
      const sourceB = createMeshPongWorkflowSource({ sessionId: 'tab-b', actors });
      const tabA = createMeshPongWorkflowRuntime(sourceA);
      const tabB = createMeshPongWorkflowRuntime(sourceB);
      try {
        await tabA.execute({ command: 'createRoom', input: { code: 'PONG42' } });
        await tabB.execute({ command: 'joinRoom' });
        await tabA.execute({ command: 'claimSeat', input: { side: 'left' } });
        await tabB.execute({ command: 'claimSeat', input: { side: 'right' } });
        await tabA.execute({ command: 'setReady', input: { ready: true } });
        expect(tabA.get('states')).toMatchObject({
          readiness: '1 / 2',
          canStart: false,
          isHost: true,
        });
        expect(tabB.get('states')).toMatchObject({
          readiness: '1 / 2',
          canStart: false,
          isHost: false,
        });

        await tabB.execute({ command: 'setReady', input: { ready: true } });
        await sourceA.refresh();
        await sourceB.refresh();
        expect(tabA.get('states')).toMatchObject({
          readiness: '2 / 2',
          canStart: true,
          isHost: true,
        });
        expect(tabB.get('states')).toMatchObject({
          readiness: '2 / 2',
          canStart: false,
          isHost: false,
        });
        expect(sourceB.snapshot().can?.({ type: 'BEGIN_MATCH' })).toBe(false);

        await tabB.execute({ command: 'beginMatch' });
        expect(tabB.get('states')).toMatchObject({ rejection: 'not-host', screen: 'table' });
        await tabA.execute({ command: 'beginMatch' });
        // Room produces only a roster handoff. Match stays in its own actor-owned lobby phase.
        expect(tabA.get('states')).toMatchObject({
          screen: 'table',
          roomCode: 'PONG42',
          isHost: true,
        });
        expect(tabB.get('states')).toMatchObject({ roomCode: 'PONG42', isHost: false });

        const connections: string[] = [];
        const subscription = tabB.watch((states) => connections.push(states.connection));
        try {
          await tabB.execute({ command: 'projectConnection', input: { state: 'disconnected' } });
          await tabB.execute({ command: 'projectConnection', input: { state: 'connected' } });
          expect(connections).toEqual(['connected', 'disconnected', 'connected']);
          expect(tabA.get('states').connection).toBe('connected');
        } finally {
          subscription.unsubscribe();
        }
      } finally {
        tabA.dispose();
        tabB.dispose();
        sourceA.close();
        sourceB.close();
      }
    } finally {
      await started.stop();
    }
  });
});

describe('Mesh Pong workflow screen adapters', () => {
  it('renders accessible Lobby and Table facts without owning lifecycle state', () => {
    const root = document.createElement('div');
    const lobby = projectMeshPongWorkflow(createInitialMeshPongWorkflow('tab-a'));
    renderLobbyScreen(root, lobby);
    expect(root.querySelector('h2')?.textContent).toBe('Lobby');
    expect(root.querySelector('[role="status"]')?.textContent).toContain('connected');

    const workflow = reduceMeshPongWorkflow(createInitialMeshPongWorkflow('tab-a'), {
      type: 'ROOM_PROJECTED',
      room: prepareReadyRoom(),
    });
    renderTableScreen(root, projectMeshPongWorkflow(workflow));
    expect(root.querySelector('h2')?.textContent).toBe('Table PONG42');
    expect(root.querySelectorAll('[data-seat]')).toHaveLength(2);
    expect(root.textContent).toContain('2 / 2 ready');
  });
});

describe('Mesh Pong topology ownership', () => {
  it('keeps room and match lifecycle in separate server actors', () => {
    expect(pong.actors.room.address).toBe('actor://pong-server/room-lobby');
    expect(pong.actors.matchCoordinator.address).toBe('actor://pong-server/match-coordinator');
  });
});
