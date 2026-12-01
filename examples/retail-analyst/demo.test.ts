// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

const argv = process.argv;
const exitCode = process.exitCode;
const baseUrl = 'http://127.0.0.1:8000/v1';
const model = 'inkling-test';

afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('routes the analyst to local generation and records the selected provider and model', async () => {
  process.argv = [...argv.slice(0, 2), '--local', '--json'];
  vi.stubEnv('ACTOR_WEB_LOCAL_BASE_URL', baseUrl);
  vi.stubEnv('ACTOR_WEB_LOCAL_MODEL', model);
  vi.stubEnv('OPENAI_API_KEY', 'unused-test-key');
  vi.stubEnv('OPENAI_ANALYST_MODEL', 'unused-hosted-model');
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json({
      choices: [
        {
          message: {
            role: 'assistant',
            content: JSON.stringify({ hypotheses: [], causation: 'not-established' }),
          },
        },
      ],
    })
  );
  vi.stubGlobal('fetch', fetch);
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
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
  });
  const events = stdout.mock.calls.flatMap(([lines]) =>
    String(lines)
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  );
  expect(events.find(({ type }) => type === 'model.requested')).toMatchObject({
    payload: { model: { provider: 'local', model } },
  });
  expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({ mode: 'local', model });
});

it.each(['--live', '--responses', '--reasoning-summary'])(
  'rejects %s with --local before the demo or paired evaluation can dispatch',
  async (flag) => {
    process.argv = [...argv.slice(0, 2), '--local', flag];
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    vi.resetModules();
    await expect(import('./demo.js')).rejects.toThrow('--local cannot be combined');
    await expect(import('./evaluate.js')).rejects.toThrow('--local cannot be combined');
    expect(fetch).not.toHaveBeenCalled();
  }
);
