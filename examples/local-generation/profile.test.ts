// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { resolveLocalGeneration } from './index.js';

it('selects the target, never the draft model or a hosted provider', () => {
  expect(resolveLocalGeneration({ OPENAI_ANALYST_MODEL: 'hosted' })).toEqual({
    endpoint: 'http://127.0.0.1:8000/v1/chat/completions',
    model: 'Inkling-2-Mini-4bit',
  });
});

it.each([
  '',
  'https://api.openai.com/v1',
  'http://127.1/v1',
  'http://localhost:65536',
  'http://127.0.0.1:8000/v1?auth=abc',
])('rejects invalid override %j instead of falling back', (base) => {
  expect(() => resolveLocalGeneration({ ACTOR_WEB_LOCAL_BASE_URL: base })).toThrow();
});

it('loads only the local CLI settings from the optional root file; shell values win', () => {
  const dir = mkdtempSync(join(tmpdir(), 'actor-web-local-config-'));
  try {
    const pkg = join(dir, 'examples/local-generation');
    mkdirSync(pkg, { recursive: true });
    const preload = join(pkg, 'load-env.mjs');
    copyFileSync(new URL('./load-env.js', import.meta.url), preload);
    const run = () =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            '--import',
            preload,
            '-e',
            'console.log(JSON.stringify([process.env.ACTOR_WEB_LOCAL_MODEL, process.env.ACTOR_WEB_LOCAL_BASE_URL, process.env.UNRELATED]))',
          ],
          { env: { ACTOR_WEB_LOCAL_MODEL: 'shell-model' }, encoding: 'utf8' }
        )
      );
    expect(run()).toEqual(['shell-model', null, null]);
    writeFileSync(
      join(dir, '.env.local'),
      'ACTOR_WEB_LOCAL_MODEL=file-model\nACTOR_WEB_LOCAL_BASE_URL=http://localhost:9876/v1\nUNRELATED=leave-unset\n'
    );
    expect(run()).toEqual(['shell-model', 'http://localhost:9876/v1', null]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
