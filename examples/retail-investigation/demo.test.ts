// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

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

it('keeps adaptive local generation bounded and reports a rejected redirect without fallback', async () => {
  const argv = process.argv;
  const exitCode = process.exitCode;
  const dir = mkdtempSync(join(tmpdir(), 'investigation-local-'));
  const output = join(dir, 'report.json');
  const model = 'inkling-test';
  const baseUrl = 'http://127.0.0.1:8000/v1';
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.redirect('https://example.invalid/redirect', 307));
  try {
    process.argv = [
      ...argv.slice(0, 2),
      '--local',
      '--json',
      '--output',
      output,
      '--max-reads',
      '2',
    ];
    vi.stubEnv('OPENAI_API_KEY', 'unused-test-key');
    vi.stubEnv('ACTOR_WEB_LOCAL_BASE_URL', baseUrl);
    vi.stubEnv('ACTOR_WEB_LOCAL_MODEL', model);
    vi.stubGlobal('fetch', fetch);
    vi.resetModules();
    await import('./demo.js');

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      `${baseUrl}/chat/completions`,
      expect.objectContaining({
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
      })
    );
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      model,
      messages: expect.any(Array),
      parallel_tool_calls: false,
      temperature: 0,
      max_completion_tokens: 900,
    });
    const report = JSON.parse(readFileSync(output, 'utf8'));
    const expectedModel = { provider: 'local', model };
    expect(report).toMatchObject({
      mode: 'local',
      model: expectedModel,
      bounds: { maxReadsPerAssignment: 2, retries: 0 },
      runs: [
        {
          trace: {
            events: expect.arrayContaining([
              expect.objectContaining({
                type: 'model.requested',
                payload: expect.objectContaining({ model: expect.objectContaining(expectedModel) }),
              }),
            ]),
          },
        },
      ],
    });
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toMatchObject({
      mode: 'local',
      status: 'rejected',
      code: 'LLM_PROVIDER_UNAVAILABLE',
    });
    expect(process.exitCode).toBe(1);
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true });
  }
});
