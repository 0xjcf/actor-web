import { pathToFileURL } from 'node:url';
import {
  type ActorAgentLlmProvider,
  type AgentTraceOptions,
  createLlmProvider,
} from '@actor-web/agent';
import { createTerminalTraceReporter } from '@actor-web/agent/terminal';
import { resolveLocalGeneration } from '@actor-web/example-local-generation';
import { openRefundReview, type RefundApproval } from './approval.js';
import { answerPolicy, type PolicyAssignment, type PolicyResult } from './assistant.js';
import { localEmbeddings } from './embeddings.js';
import {
  type Caller,
  defaultRequest,
  fixtureApprover,
  fixturePrincipal,
  policies,
  tickets,
} from './fixtures.js';

const scriptedProvider: ActorAgentLlmProvider = ({ messages }) => {
  const prompt = messages.find(({ role }) => role === 'user');
  if (!prompt) throw new Error('Missing policy assignment.');
  const { evidence } = JSON.parse(prompt.content) as PolicyAssignment;
  const section =
    evidence.find(({ route }) => route === 'exception-review') ??
    evidence.find(({ route }) => route === 'standard-review');
  // Deliberately leave eligibility to the host: both frontline fixtures propose the same review.
  const decision = section
    ? { status: 'recommend', route: section.route, citationId: section.id }
    : { status: 'abstain' };
  return {
    ok: true,
    value: { message: { role: 'assistant', content: JSON.stringify(decision) } },
  };
};

const cases = [
  { id: 'late-delivery', caller: 'frontline', request: defaultRequest },
  { id: 'on-time-control', caller: 'frontline', request: { ...defaultRequest, ticketId: 'E-106' } },
  { id: 'supervisor', caller: 'supervisor', request: defaultRequest },
  { id: 'other-store', caller: 'other-store', request: defaultRequest },
] as const;

type Report = {
  caseId: (typeof cases)[number]['id'];
  ticketId: string;
  caller: Caller;
  result: PolicyResult;
  approval?: RefundApproval;
  modelCalls: number;
  embeddingCalls: number;
};

const callerLabels = {
  frontline: 'East frontline',
  supervisor: 'East operations supervisor',
  'other-store': 'West operations supervisor',
} as const;
const caseLabels = {
  'late-delivery': 'Late delivery',
  'on-time-control': 'On-time control (scripted)',
  supervisor: 'Exception review',
  'other-store': 'Cross-store access',
} as const;
const routeLabels = {
  'standard-review': 'Standard fee review',
  'exception-review': 'Operations exception review',
} as const;
const formatUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function formatApproval(approval?: RefundApproval): string {
  if (!approval) return 'Unavailable — no verified shipping fee to approve';
  if (approval.status === 'pending') return 'Pending — refund not approved';
  if (approval.status === 'declined') return `Declined by ${approval.decidedBy}`;
  return `Approved by ${approval.decidedBy} (simulated human) — ${formatUsd.format(approval.request.amountCents / 100)} expedited shipping fee only`;
}

function formatPolicyReport({
  caseId,
  ticketId,
  caller,
  result,
  approval,
  modelCalls,
  embeddingCalls,
}: Report): string {
  const label = `${ticketId} · ${callerLabels[caller]} · ${caseLabels[caseId]}`;
  const calls = `  Calls: ${modelCalls} model, ${embeddingCalls} embedding`;
  if (result.status === 'recommended' || result.status === 'blocked') {
    const blocked = result.status === 'blocked' ? result : undefined;
    const proposal = result.status === 'blocked' ? result.proposal : result;
    const { delivery, citation, route } = proposal;
    const outcome = blocked
      ? `Not eligible for refund review — ${blocked.reason === 'DELIVERED_ON_TIME' ? 'order arrived on time' : 'shipping was not expedited'}`
      : `Eligible for refund review — ${routeLabels[route]}`;
    return [
      label,
      `  Eligibility: ${outcome}`,
      `  Approval: ${blocked ? 'Not requested' : formatApproval(approval)}`,
      ...(blocked ? [`  Proposed route: ${routeLabels[route]}`] : []),
      `  Policy: ${citation.title} (${citation.id})`,
      `  Delivery: Promised ${delivery.promisedDate}; delivered ${delivery.deliveryDate} (${delivery.expedited ? 'expedited' : 'not expedited'}; order date ${delivery.orderDate})`,
      calls,
    ].join('\n');
  }
  const outcome =
    result.status === 'abstained'
      ? {
          'ticket-unavailable': 'Ticket unavailable for this caller',
          'no-matching-policy': 'No matching policy',
          'model-abstained': 'Model made no recommendation',
        }[result.reason]
      : `${result.status === 'rejected' ? 'Candidate rejected' : 'Run failed'} (${result.code})`;
  return [
    label,
    `  Eligibility: Not determined — ${outcome}`,
    '  Approval: Not requested',
    calls,
  ].join('\n');
}

export function formatPolicySummary(reports: readonly Report[]): string {
  return [
    'Policy review results\n=====================\nFee review requires expedited shipping and a missed delivery promise.',
    ...reports.map(formatPolicyReport),
    'Refund execution is not part of the demo. No refund was issued.',
  ].join('\n\n');
}

type DemoEnvironment = Readonly<Record<string, string | undefined>>;

export function policyOutputProjection(args: readonly string[]) {
  const summary = args.includes('--summary');
  const json = args.includes('--json');
  const noTrace = args.includes('--no-trace');
  const generated = args.includes('--local') || args.includes('--live');
  return {
    format: summary || (generated && !json && !noTrace) ? 'summary' : 'jsonl',
    trace: !noTrace && (args.includes('--trace') || (!summary && !json)),
  } as const;
}

export async function runPolicyDemo(
  args: readonly string[],
  env: DemoEnvironment,
  {
    fetch,
    onTrace,
  }: {
    readonly fetch?: typeof globalThis.fetch;
    readonly onTrace?: AgentTraceOptions['onEvent'];
  } = {}
): Promise<{ reports: Report[]; exitCode: number }> {
  const live = args.includes('--live');
  const local = args.includes('--local');
  if (local && (live || args.includes('--responses') || args.includes('--reasoning-summary')))
    throw new Error('--local cannot be combined with --live, --responses, or --reasoning-summary.');
  const simulateApproval = args.includes('--simulate-approval');
  const flags = [
    '--local',
    '--live',
    '--responses',
    '--embeddings',
    '--trace',
    '--json',
    '--summary',
    '--no-trace',
    '--simulate-approval',
  ];
  if (
    args.some((arg) => !flags.includes(arg)) ||
    (!live && args.includes('--responses')) ||
    (args.includes('--summary') && args.includes('--json')) ||
    (args.includes('--trace') && args.includes('--no-trace'))
  ) {
    throw new Error(
      'Usage: policy-retrieval [--trace | --no-trace] [--json | --summary] [--embeddings] [--simulate-approval] [--local | --live [--responses]]'
    );
  }
  if (live && !env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is required for --live.');
  const localGeneration = local ? resolveLocalGeneration(env) : undefined;
  const model = localGeneration
    ? localGeneration.model
    : live
      ? (env.OPENAI_ANALYST_MODEL ?? 'gpt-4.1-mini')
      : 'policy-fixture';
  const responses = live && (args.includes('--responses') || /(?:^|-)codex(?:-|$)/i.test(model));
  const generated = local || live;
  const provider = generated
    ? createLlmProvider({
        endpoint: localGeneration
          ? localGeneration.endpoint
          : responses
            ? 'https://api.openai.com/v1/responses'
            : 'https://api.openai.com/v1/chat/completions',
        model,
        ...(live ? { headers: { authorization: `Bearer ${env.OPENAI_API_KEY}` } } : {}),
        timeoutMs: 30_000,
        parallelToolCalls: false,
        fetch: local
          ? (url, init) => (fetch ?? globalThis.fetch)(url, { ...init, redirect: 'error' })
          : fetch,
      })
    : scriptedProvider;

  const embeddingModel = env.POLICY_EMBEDDING_MODEL;
  const embeddingUrl = env.POLICY_EMBEDDING_URL;
  const semantic = args.includes('--embeddings');
  if (semantic && (!embeddingUrl || !embeddingModel?.trim())) {
    throw new Error('Set POLICY_EMBEDDING_URL and POLICY_EMBEDDING_MODEL for --embeddings.');
  }
  const embed =
    semantic && embeddingUrl && embeddingModel
      ? localEmbeddings(embeddingUrl, embeddingModel, fetch)
      : undefined;
  const trace =
    onTrace && !args.includes('--no-trace')
      ? {
          onEvent: onTrace,
          model: {
            provider: local ? 'local' : live ? 'openai' : 'scripted',
            model,
            settings: {
              status: 'captured' as const,
              value: {
                api: generated ? (responses ? 'responses' : 'chat-completions') : 'fixture',
                retrieval: embed ? 'cosine' : 'lexical',
              },
            },
          },
        }
      : undefined;
  const reports: Report[] = [];
  for (const { id: caseId, caller, request } of cases) {
    // A real model may correctly abstain; the intentional error only belongs in the fixture.
    if (generated && caseId === 'on-time-control') continue;
    let modelCalls = 0;
    let embeddingCalls = 0;
    const countedProvider: ActorAgentLlmProvider = (request, context) => {
      modelCalls++;
      return provider(request, context);
    };
    const result = await answerPolicy(
      request,
      fixturePrincipal(caller),
      {
        policies,
        tickets,
        provider: countedProvider,
        embed:
          embed &&
          ((texts, signal) => {
            embeddingCalls++;
            return embed(texts, signal);
          }),
        trace,
      },
      new AbortController().signal
    );
    const review = openRefundReview(`${caseId}:${request.ticketId}`, result);
    // The role comparisons are independent walkthroughs. Simulate exactly one human decision.
    if (simulateApproval && caseId === 'late-delivery' && review) {
      review.decide(fixtureApprover, {
        reviewId: review.read().request.reviewId,
        decision: 'approve',
      });
    }
    reports.push({
      caseId,
      caller,
      ticketId: request.ticketId,
      result,
      ...(review ? { approval: review.read() } : {}),
      modelCalls,
      embeddingCalls,
    });
  }
  const failed = reports.some(({ caseId, result }) =>
    caseId === 'on-time-control'
      ? result.status !== 'blocked' || result.reason !== 'DELIVERED_ON_TIME'
      : result.status === 'failed' || result.status === 'rejected' || result.status === 'blocked'
  );
  const approvalMissing =
    simulateApproval &&
    reports.find(({ caseId }) => caseId === 'late-delivery')?.approval?.status !== 'approved';
  return { reports, exitCode: failed || approvalMissing ? 1 : 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const projection = policyOutputProjection(args);
    const { reports, exitCode } = await runPolicyDemo(args, process.env, {
      onTrace: projection.trace
        ? createTerminalTraceReporter({
            color: process.env.NO_COLOR === undefined && Boolean(process.stderr.isTTY),
            writeLine: (line) => console.error(line),
          })
        : undefined,
    });
    if (projection.format === 'jsonl') {
      for (const report of reports) console.log(JSON.stringify(report));
    } else {
      console.log(formatPolicySummary(reports));
    }
    process.exitCode = exitCode;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Policy retrieval demo failed.');
    process.exitCode = 1;
  }
}
