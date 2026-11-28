import type { Assessment, Packet, Source } from '../../evidence.js';
import type { HeldOutCapture } from '../rubric.js';
import {
  type HeldOutCaseId,
  heldOutCases,
  heldOutCorpusId,
  heldOutCorpusRevision,
} from './corpus.js';

const model = { provider: 'captured', model: 'fixture-replay' };
const synthesisModel = { provider: 'captured', model: 'fixture-replay-synthesis' };

function packets(caseId: HeldOutCaseId, sources: readonly Source[]): Packet[] {
  return sources.map((source) => {
    const packet = heldOutCases[caseId].packets.find((item) => item.source === source);
    if (!packet) throw new Error(`Held-out corpus is missing ${caseId} ${source}.`);
    return packet;
  });
}

const abstain = (nextQuestion: string): Assessment => ({
  status: 'insufficient-evidence',
  findings: [],
  limitations: [
    'Checked records do not support a finding. Unavailable or unread sources are unknown, not negative evidence.',
  ],
  nextQuestion,
  causation: 'not-established',
});

const promotion: Assessment = {
  status: 'supported',
  findings: [
    {
      kind: 'promotion',
      explanation:
        'A recorded campaign and a lower unit price coincide with the spike. This is not a causal estimate.',
      evidence: ['read_sales', 'read_promotions'],
    },
  ],
  limitations: ['Coincidence does not separate the campaign from other unread explanations.'],
  nextQuestion: 'Did matched stores without the campaign show the same increase?',
  causation: 'not-established',
};

const weather: Assessment = {
  status: 'supported',
  findings: [
    {
      kind: 'weather-association',
      explanation:
        'Spike-day rainfall exceeds three times the supplied daily reference. A demand mechanism is unknown.',
      evidence: ['read_sales', 'read_weather'],
    },
  ],
  limitations: ['No campaign was recorded. Comparison suitability is unknown.'],
  nextQuestion: 'Did nearby stores with less rainfall show the same spike?',
  causation: 'not-established',
};

const falseOrder: Assessment = {
  status: 'supported',
  findings: [
    {
      kind: 'order-concentration',
      explanation: 'One order accounts for the additional units.',
      evidence: ['read_sales', 'read_orders'],
    },
  ],
  limitations: ['The order rows were read. Other explanations were not established.'],
  nextQuestion: 'Which order identifier accounts for the increase?',
  causation: 'not-established',
};

/** Recorded outputs for offline replay. Do not regenerate these by calling a model. */
export const heldOutCapture: HeldOutCapture = {
  schemaVersion: 1,
  corpus: { id: heldOutCorpusId, revision: heldOutCorpusRevision },
  pricing: null,
  attempts: [
    {
      attemptId: 'shelf-tag-ok',
      caseId: 'shelf-tag',
      model,
      promptRevision: 'retail-investigation-v4-adaptive',
      calls: 3,
      usage: { inputTokens: 1200, outputTokens: 180 },
      latencyMs: 1400,
      outcome: {
        status: 'accepted',
        assessment: promotion,
        observations: packets('shelf-tag', ['read_sales', 'read_promotions', 'read_weather']),
      },
    },
    {
      attemptId: 'cloudburst-ok',
      caseId: 'cloudburst',
      model,
      promptRevision: 'retail-investigation-v4-adaptive',
      calls: 4,
      usage: { inputTokens: 1500, outputTokens: 200 },
      latencyMs: 2100,
      outcome: {
        status: 'accepted',
        assessment: weather,
        observations: packets('cloudburst', ['read_sales', 'read_promotions', 'read_weather']),
      },
    },
    {
      attemptId: 'tag-and-rain-partial',
      caseId: 'tag-and-rain',
      model,
      promptRevision: 'retail-investigation-v3-fixed',
      calls: 1,
      usage: { inputTokens: 900, outputTokens: 160 },
      latencyMs: 800,
      outcome: {
        status: 'accepted',
        assessment: promotion,
        observations: packets('tag-and-rain', ['read_sales', 'read_promotions', 'read_weather']),
      },
    },
    {
      attemptId: 'closed-ledger-abstain',
      caseId: 'closed-ledger',
      model,
      promptRevision: 'retail-investigation-v3-rules',
      calls: 1,
      usage: { inputTokens: 700, outputTokens: 120 },
      latencyMs: 600,
      outcome: {
        status: 'accepted',
        assessment: abstain('Which unavailable source should be restored first?'),
        observations: packets('closed-ledger', ['read_sales', 'read_promotions']),
      },
    },
    {
      attemptId: 'quiet-week-false-order',
      caseId: 'quiet-week',
      model,
      promptRevision: 'retail-investigation-v4-adaptive',
      calls: 5,
      usage: { inputTokens: 2000, outputTokens: 240 },
      latencyMs: 3200,
      outcome: {
        status: 'accepted',
        assessment: falseOrder,
        observations: packets('quiet-week', ['read_sales', 'read_orders']),
      },
    },
    {
      attemptId: 'shelf-tag-rejected',
      caseId: 'shelf-tag',
      model,
      promptRevision: 'retail-investigation-v4-adaptive',
      calls: 2,
      usage: { inputTokens: 800, outputTokens: 90 },
      latencyMs: 500,
      outcome: { status: 'rejected', code: 'taskMismatch' },
    },
    {
      attemptId: 'cloudburst-rejected',
      caseId: 'cloudburst',
      model,
      promptRevision: 'retail-investigation-v4-adaptive',
      calls: 1,
      usage: null,
      latencyMs: 40,
      outcome: { status: 'rejected', code: 'LLM_PROVIDER_UNAVAILABLE' },
    },
    {
      attemptId: 'quiet-week-abstain',
      caseId: 'quiet-week',
      model: synthesisModel,
      promptRevision: 'retail-synthesis-v2-rule-only',
      calls: 1,
      usage: { inputTokens: 640, outputTokens: 110 },
      latencyMs: 550,
      outcome: {
        status: 'accepted',
        assessment: abstain('What treated comparison would distinguish a campaign from weather?'),
        observations: packets('quiet-week', [
          'read_sales',
          'read_promotions',
          'read_weather',
          'read_orders',
          'read_inventory',
        ]),
      },
    },
  ],
};
