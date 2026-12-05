import { expect, test } from 'vitest';
import type { LessonEvent } from './lesson-events.js';
import { runScriptedLesson } from './lesson-run.js';

test('the gallery runs the analyzer with host facts and one scripted advisory call', async () => {
  const events: LessonEvent[] = [];
  const result = await runScriptedLesson((event) => events.push(event));
  expect(events.map(({ type }) => type)).toEqual([
    'facts',
    'requested',
    'returned',
    'validated',
    'complete',
  ]);
  const request = events.find((event) => event.type === 'requested');
  expect(JSON.parse(request?.assignment ?? '')).toMatchObject({
    facts: { productId: 'P005', increase: { percentage_increase: 200 } },
    availableReferences: [
      'sales.maximum',
      'weather.conditions',
      'weather.precipitation',
      'weather.temperature',
      'weather.special_event',
    ],
  });
  expect(request?.tools).toEqual([]);
  expect(events.find((event) => event.type === 'validated')).toMatchObject({
    validator: 'retail-advisory',
    passed: true,
  });
  expect(result.analysis.facts.increase).toEqual({
    date: '2024-01-12',
    amount_before_increase: 114,
    amount_after_increase: 342,
    percentage_increase: 200,
  });
  expect(result).toMatchObject({
    hostReads: 2,
    calculations: 1,
    metrics: { modelCalls: 1, toolCalls: 0 },
    analysis: {
      advisory: {
        causation: 'not-established',
        hypotheses: [{ evidence: ['sales.maximum', 'weather.conditions'] }],
      },
    },
  });
  expect(
    result.trace.find((event) => event.type === 'model.requested')?.payload.model
  ).toMatchObject({ provider: 'scripted', model: 'retail-fixture' });
});
