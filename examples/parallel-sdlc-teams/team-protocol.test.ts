// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { expectOk, ok, registerDefaults } from './definitions.js';
import { checkout, profile } from './scenario.js';
import { stageSessions } from './stage-sessions.js';
import { planLabel } from './stages.js';
import { type StageCompletion, teamBehavior } from './team-protocol.js';

it('admits once, rejects foreign, stale and replayed completions, and records only accepted evidence', async () => {
  const { Address } = await import('@actor-web/runtime/browser');
  const { startTeams } = await import('./teams.js');
  const app = await startTeams();
  try {
    const assignment = expectOk(app.registry.pin(checkout, registerDefaults(app.registry)));
    const id = 'admission-test';
    const sessions = stageSessions(app.system, assignment, id, () => {});
    const capability = crypto.randomUUID();
    const team = await app.system.spawn(teamBehavior(assignment, id, sessions, capability, false), {
      id,
    });
    const run = { type: 'RUN_TEAM', injectWrongCandidate: false } as const;
    const accepted = expectOk(await team.ask(run));
    if (accepted.phase !== 'accepted') throw new Error('Expected Plan admission');
    const complete: StageCompletion = {
      type: 'STAGE_COMPLETED',
      capability,
      dispatchId: accepted.order.dispatchId,
      stage: {
        role: 'plan',
        definition: assignment.team.plan,
        sessionAddress: Address.from({ node: 'sdlc', id: `${id}-plan` }),
      },
      result: ok(planLabel(checkout)),
    };
    expect(await team.ask(run)).toMatchObject({ ok: false });
    for (const changed of [
      { capability: crypto.randomUUID() },
      { dispatchId: crypto.randomUUID() },
      {
        stage: {
          ...complete.stage,
          sessionAddress: Address.from({ node: 'sdlc', id: 'peer-plan' }),
        },
      },
      { result: ok(planLabel(profile)) },
    ])
      expect(await team.ask({ ...complete, ...changed })).toMatchObject({ ok: false });
    expect(sessions.readRecords()).toEqual([]);
    expect(await team.ask(complete)).toMatchObject({
      ok: true,
      value: { phase: 'accepted', order: { role: 'build' } },
    });
    expect(await team.ask(complete)).toMatchObject({ ok: false });
    expect(sessions.readRecords().map((r) => r.fact)).toEqual([planLabel(checkout)]);
  } finally {
    await app.stop();
  }
});

it('keeps both Plan sessions and Team mailboxes live without AsyncLocalStorage, and stops a held lane without advancing it', async () => {
  // Select the same context storage used by a browser before importing the runtime.
  const loader =
    typeof process.getBuiltinModule === 'function'
      ? vi.spyOn(process, 'getBuiltinModule').mockReturnValue(undefined)
      : undefined;
  vi.resetModules();
  const [{ startTeams }, { Address, parse }] = await Promise.all([
    import('./teams.js'),
    import('@actor-web/runtime/browser'),
  ]);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered: string[] = [];
  const progress: string[] = [];
  const app = await startTeams({
    paceStage: async (role, { taskId }) => {
      if (role === 'plan') {
        entered.push(taskId);
        await gate;
      }
    },
    observeStage: (e) => {
      progress.push(`${e.taskId}:${e.role}:${e.status}`);
    },
  });
  let runs: Promise<unknown> = Promise.resolve();
  try {
    const roster = registerDefaults(app.registry);
    const a = expectOk(await app.allocateTeam(checkout, roster));
    const b = expectOk(await app.allocateTeam(profile, roster));
    const first = app.runTeam(a.address);
    const second = app.runTeam(b.address);
    runs = Promise.all([first, second]);
    await vi.waitFor(() => expect(entered.sort()).toEqual([checkout.id, profile.id]));
    const team = await app.system.lookup(a.address);
    const plan = await app.system.lookup(
      Address.from({ node: 'sdlc', id: `${parse(a.address).id}-plan` })
    );
    if (!team || !plan) throw new Error('Missing pending lane');
    expect(await team.ask({ type: 'RUN_TEAM', injectWrongCandidate: true }, 500)).toMatchObject({
      ok: false,
    });
    const state = team.getSnapshot().context;
    if (
      !state ||
      typeof state !== 'object' ||
      !('order' in state) ||
      typeof state.order !== 'object' ||
      !state.order ||
      !('dispatchId' in state.order)
    )
      throw new Error('Missing pending order');
    expect(
      await plan.ask({ type: 'RUN_STAGE', dispatchId: state.order.dispatchId }, 500)
    ).toMatchObject({ ok: false, reason: 'INVALID_STAGE_RUN' });
    await team.stop();
    expect(await first).toEqual({ ok: false, reason: 'TEAM_NOT_FOUND' });
    expect(await app.system.lookup(plan.address)).toBeUndefined();
    release();
    expect(expectOk(await second).stages).toHaveLength(5);
    expect(entered).toHaveLength(2);
    expect(progress.filter((e) => e.startsWith(`${checkout.id}:`))).toEqual([
      `${checkout.id}:plan:running`,
    ]);
  } finally {
    release();
    await runs;
    await app.stop();
    loader?.mockRestore();
    vi.resetModules();
  }
});
