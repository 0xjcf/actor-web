// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRunTraceSnapshot } from '@actor-web/agent';
import { expect, it, vi } from 'vitest';

it('reports the same scripted model and dispatch counts as the hybrid model session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'retail-report-'));
  const file = join(dir, 'report.json');
  const argv = process.argv;
  const exitCode = process.exitCode;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    process.argv = [
      ...argv.slice(0, 2),
      '--strategy',
      'hybrid',
      '--synthesis-gate',
      '--json',
      '--output',
      file,
    ];
    vi.resetModules();
    await import('./demo.js');
    const {
      model,
      runs: [run],
    } = JSON.parse(await readFile(file, 'utf8'));
    expect(model).toEqual({
      provider: 'scripted',
      model: 'observation-driven-rules',
      settings: { status: 'captured', value: {} },
    });
    expect(run).toMatchObject({
      status: 'accepted',
      hostReads: 2,
      attemptedReads: 2,
      modelSelectedReads: 0,
      modelCalls: 1,
    });
    expect(run.observations).toHaveLength(2);
    const trace: AgentRunTraceSnapshot = run.trace;
    expect(trace.events.find((e) => e.type === 'model.requested')?.payload.model).toEqual(model);
    expect(trace.metrics).toMatchObject({
      modelCalls: run.modelCalls,
      toolCalls: run.modelSelectedReads,
    });
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([false, true])('keeps comparison stdout JSON-only (terminal trace: %s)', async (trace) => {
  const argv = process.argv;
  const exitCode = process.exitCode;
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    process.argv = [
      ...argv.slice(0, 2),
      '--compare',
      '--color',
      ...(trace ? ['--trace-terminal'] : []),
    ];
    vi.resetModules();
    await import('./demo.js');

    const summaries = stdout.mock.calls.map(([line]) => JSON.parse(line));
    expect(summaries).toHaveLength(18);
    if (trace) {
      const blocks = stderr.mock.calls.map(([block]) => block);
      expect(blocks.filter((block) => block.startsWith('\nEVALUATION ·'))).toEqual(
        summaries.map(({ caseId, strategy }) => `\nEVALUATION · ${caseId} · ${strategy}`)
      );
      expect(blocks.filter((block) => block.includes('\u001b[90mRUN START'))).toHaveLength(18);
      expect(blocks.some((block) => block.includes('TOOL REQUEST · read_sales'))).toBe(true);
    } else {
      expect(stderr).not.toHaveBeenCalled();
    }
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    vi.restoreAllMocks();
  }
});
