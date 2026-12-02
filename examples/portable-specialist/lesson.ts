import { type ReviewStep, runReviewLesson } from './lesson-run.js';
import type { ReviewCase } from './scripted-review.js';

function element<T extends HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}

const cases = element<HTMLFieldSetElement>('review-case');
const run = element<HTMLButtonElement>('run-review');
const skip = element<HTMLButtonElement>('skip-review-playback');
const status = element('review-status');
const empty = element('review-empty');
const timeline = element('review-timeline');
const steps = element('review-steps');
const stepTitle = element('review-step-title');
const stepDescription = element('review-step-description');
const stepApi = element('review-step-api');
const stepObservation = element('review-step-observation');
const result = element('review-result');
const verdict = element('review-verdict');
const counts = element('review-counts');
const citation = element('review-citation');
const citationPath = element('review-citation-path');
const citationExcerpt = element('review-citation-excerpt');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const pretty = (value: unknown) => JSON.stringify(value, null, 2);

const labels = {
  assignment: ['Start assignment', 'model.requested'],
  request: ['Propose tool call', 'tool.requested'],
  observed: ['Observe read result', 'tool.observed'],
  feedback: ['Pass result to provider', 'model.requested'],
  refused: ['Refuse tool call', 'tool.rejected'],
  candidate: ['Receive raw candidate', 'run.completed'],
  validation: ['Validate citation', 'output.validated'],
} as const;

function explain(step: ReviewStep) {
  switch (step.kind) {
    case 'assignment':
      return {
        description:
          'The host grants one tool and encodes only the request and file paths. The provider does not get the source text yet.',
        api: 'const agent = createAgent({ spec, provider, grants: [readSource.name], /* … */ });\nconst handle = agent.start(snapshot, { signal, evidence: binding });',
        observation: `Tools advertised: ${step.tools.join(', ')}\nUser message: ${step.task}`,
      };
    case 'request':
      return {
        description:
          'The provider proposes a call. Actor-Web checks the grant before the host can validate the input and dispatch the handler.',
        api: 'createAgent({ /* … */ toolHandlers: [{ name, validateInput, execute }] });',
        observation: pretty({ name: step.name, toolCallId: step.callId, input: step.input }),
      };
    case 'observed':
      return {
        description:
          'The host accepted the path. The handler read the in-memory fixture and recorded the exact text it returned in this run’s ledger.',
        api: 'const source = sources.get(path);\nif (typeof source === "string") ledger.record(path, source);\nreturn source;',
        observation: `Call: ${step.callId}\nValidated path: ${step.path}\nReturned source:\n${step.source}`,
      };
    case 'feedback':
      return {
        description:
          'Actor-Web sends a tool-role message back to the provider. The script uses its output to build the citation, rather than reading the inventory itself.',
        api: 'const last = request.messages.at(-1);\nconst result = JSON.parse(last.content);\nreturn cite(result.output);',
        observation: `Role: tool\nTool: ${step.name}\nCall: ${step.callId}\nMessage content: ${step.content}`,
      };
    case 'refused':
      return {
        description:
          step.code === 'TOOL_DENIED'
            ? 'A registered handler is not a grant. Actor-Web refused the proposed tool before the handler could run.'
            : 'The tool had a grant, but the host refused the requested path before the handler could run.',
        api:
          step.code === 'TOOL_DENIED'
            ? 'createAgent({ /* … */ grants: [readSource.name] });'
            : 'if (!sources.has(result.data.path)) {\n  throw new AgentRunnerError("PATH_DENIED", /* … */);\n}',
        observation: pretty({ name: step.name, toolCallId: step.callId, code: step.code }),
      };
    case 'candidate':
      return {
        description:
          'The provider finished its reply. Actor-Web records it as raw output; the host has not accepted it.',
        api: 'const raw = await handle.result; // not yet validated',
        observation: step.candidate,
      };
    case 'validation':
      return {
        description:
          'The host parses JSON, checks the citation shape, then checks the quoted text and path against read results from this run—not against the inventory.',
        api: 'structured(citation, {\n  check: (finding) => ledger.matches(finding) ? undefined : "Citation not observed",\n});\nconst finding = await handle.validateOutput();',
        observation: step.checks
          .map(
            (check) => `${check.id}: ${check.outcome}${'code' in check ? ` (${check.code})` : ''}`
          )
          .join('\n'),
      };
  }
}

let controller: AbortController | undefined;
let playback: Awaited<ReturnType<typeof runReviewLesson>> | undefined;
let timer: number | undefined;
let shown = 0;
let chosen = false;
const buttons: HTMLButtonElement[] = [];

function select(step: ReviewStep, button: HTMLButtonElement) {
  for (const item of buttons) item.setAttribute('aria-pressed', String(item === button));
  const info = explain(step);
  stepTitle.textContent = labels[step.kind][0];
  stepDescription.textContent = info.description;
  stepApi.textContent = info.api;
  stepObservation.textContent = info.observation;
}

function append(step: ReviewStep) {
  const [title, event] = labels[step.kind];
  const li = document.createElement('li');
  const button = document.createElement('button');
  const detail = document.createElement('small');
  button.type = 'button';
  button.setAttribute('aria-pressed', 'false');
  detail.textContent = event;
  button.append(`${++shown}. ${title}`, detail);
  button.addEventListener('click', () => {
    chosen = true;
    select(step, button);
  });
  li.append(button);
  steps.append(li);
  buttons.push(button);
  if (!chosen) select(step, button);
  empty.hidden = true;
  timeline.hidden = false;
}

function reset() {
  controller?.abort();
  controller = undefined;
  clearTimeout(timer);
  playback = undefined;
  shown = 0;
  chosen = false;
  buttons.length = 0;
  steps.replaceChildren();
  timeline.hidden = true;
  result.hidden = true;
  citation.hidden = true;
  citationPath.textContent = '';
  citationExcerpt.textContent = '';
  skip.hidden = true;
  empty.hidden = false;
  run.disabled = false;
  run.textContent = 'Run review';
  status.textContent = 'Ready to run.';
}

function advance(finishNow = false) {
  if (!playback) return;
  do {
    const step = playback.steps[shown];
    if (step) append(step);
  } while (finishNow && shown < playback.steps.length);

  if (shown < playback.steps.length) {
    timer = window.setTimeout(advance, 330);
    return;
  }
  const focusRun = document.activeElement === skip;
  const { citation: accepted, toolCalls, modelCalls } = playback;
  const last = playback.steps.at(-1);
  const evidenceFailed =
    last?.kind === 'validation' &&
    last.checks.some(({ id, outcome }) => id === 'task.check' && outcome === 'failed');
  verdict.textContent = accepted
    ? 'Citation accepted.'
    : last?.kind === 'refused'
      ? 'Tool refused. No candidate reached validation.'
      : evidenceFailed
        ? 'Citation rejected. No matching read in this run.'
        : 'Citation rejected by output validation.';
  counts.textContent = `${modelCalls} provider ${modelCalls === 1 ? 'call' : 'calls'} · ${toolCalls} tool ${toolCalls === 1 ? 'dispatch' : 'dispatches'}`;
  result.dataset.outcome = accepted ? 'passed' : 'blocked';
  if (accepted) {
    citationPath.textContent = accepted.path;
    citationExcerpt.textContent = accepted.excerpt;
    citation.hidden = false;
  }
  result.hidden = false;
  status.textContent = `Run finished. ${verdict.textContent}`;
  controller = undefined;
  playback = undefined;
  skip.hidden = true;
  run.disabled = false;
  run.textContent = 'Run again';
  if (focusRun) run.focus();
}

async function runSelectedCase() {
  reset();
  const selected = cases.querySelector<HTMLInputElement>('input:checked');
  if (!selected) return;
  const current = new AbortController();
  controller = current;
  run.disabled = true;
  status.textContent = 'Running the specialist…';
  try {
    const observed = await runReviewLesson(selected.value as ReviewCase, current.signal);
    if (current !== controller) return;
    playback = observed;
    status.textContent = 'Playing recorded events…';
    skip.hidden = reducedMotion.matches;
    advance(reducedMotion.matches);
  } catch {
    if (current !== controller) return;
    reset();
    status.textContent = 'The lesson could not load a complete review trace. Try again.';
  }
}

run.addEventListener('click', () => void runSelectedCase());
cases.addEventListener('change', reset);
skip.addEventListener('click', () => {
  clearTimeout(timer);
  advance(true);
});
reducedMotion.addEventListener('change', () => {
  if (!reducedMotion.matches) return;
  clearTimeout(timer);
  advance(true);
});
cases.disabled = false;
run.disabled = false;
