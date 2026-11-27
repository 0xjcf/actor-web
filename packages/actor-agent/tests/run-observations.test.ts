import { expect, it } from 'vitest';
import { createRunObservations } from '../src/runner.js';

it('counts attempts by origin independently of accepted, detached observations', () => {
  const journal = createRunObservations<string, { rows: number[] }>();
  const first = journal.attempt('first', 'host');
  journal.attempt('failed', 'host');
  const third = journal.attempt('third', 'model');
  const value = { rows: [3] };
  third(value);
  value.rows.length = 0;
  first({ rows: [1] });
  expect(() => third(value)).toThrow();
  journal.observations[0].rows.length = 0;
  expect(journal.hasAttempted('failed')).toBe(true);
  expect(journal.hasAttempted('missing')).toBe(false);
  expect(journal.countAttempts()).toBe(3);
  expect(journal.countAttempts('host')).toBe(2);
  expect(journal.countAttempts('model')).toBe(1);
  expect(journal.observations).toEqual([{ rows: [3] }, { rows: [1] }]);
});
