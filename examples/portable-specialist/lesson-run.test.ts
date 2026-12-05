// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { runReviewLesson } from './lesson-run.js';
import { reviewAssignment } from './scripted-review.js';

const [{ path, source }] = reviewAssignment.files;
const citation = { path, excerpt: source };

afterEach(() => vi.unstubAllGlobals());

it('projects the grant, one observed read, its provider feedback, and the accepted citation', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const result = await runReviewLesson('grounded');
  expect(result).toEqual({
    modelCalls: 2,
    toolCalls: 1,
    citation,
    steps: [
      {
        kind: 'assignment',
        task: JSON.stringify({ request: reviewAssignment.request, paths: [path] }),
        tools: ['read_source'],
      },
      { kind: 'request', name: 'read_source', callId: 'read-1', input: { path } },
      { kind: 'observed', name: 'read_source', callId: 'read-1', path, source },
      {
        kind: 'feedback',
        name: 'read_source',
        callId: 'read-1',
        content: JSON.stringify({ ok: true, output: source }),
      },
      { kind: 'candidate', candidate: JSON.stringify(citation) },
      {
        kind: 'validation',
        outcome: 'passed',
        checks: ['json.parse', 'schema.match', 'task.check'].map((id) => ({
          id,
          outcome: 'passed',
        })),
      },
    ],
  });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['wrong-path', 'read_source', { path: 'src/not-assigned.ts' }, 'PATH_DENIED'],
  ['ungranted', 'list_sources', {}, 'TOOL_DENIED'],
] as const)(
  'projects %s as pre-dispatch refusal, without a final candidate',
  async (scenario, name, input, code) => {
    const result = await runReviewLesson(scenario);
    expect(result).toMatchObject({ modelCalls: 1, toolCalls: 0, citation: null });
    expect(result.steps.map(({ kind }) => kind)).toEqual(['assignment', 'request', 'refused']);
    expect(result.steps[0]).toMatchObject({ tools: ['read_source'] });
    expect(result.steps[1]).toEqual({ kind: 'request', name, callId: 'read-1', input });
    expect(result.steps[2]).toEqual({ kind: 'refused', name, callId: 'read-1', code });
  }
);

it('rejects the same quote without an observed read, even after a successful run', async () => {
  await expect(runReviewLesson('grounded')).resolves.toMatchObject({ citation });
  const result = await runReviewLesson('unread');
  expect(result).toMatchObject({ modelCalls: 1, toolCalls: 0, citation: null });
  expect(result.steps.map(({ kind }) => kind)).toEqual(['assignment', 'candidate', 'validation']);
  expect(result.steps[1]).toEqual({ kind: 'candidate', candidate: JSON.stringify(citation) });
  expect(result.steps[2]).toEqual({
    kind: 'validation',
    outcome: 'failed',
    checks: [
      { id: 'json.parse', outcome: 'passed' },
      { id: 'schema.match', outcome: 'passed' },
      { id: 'task.check', outcome: 'failed', code: 'TASK_MISMATCH' },
    ],
  });
});

it('does not return a playback when the case is cancelled', async () => {
  const controller = new AbortController();
  const run = runReviewLesson('grounded', controller.signal);
  controller.abort();
  await expect(run).rejects.toMatchObject({ name: 'AbortError' });
});
