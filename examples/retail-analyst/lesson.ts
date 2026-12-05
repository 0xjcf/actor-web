/// <reference types="vite/client" />
import type { Advisory, Evidence } from './evidence.js';
import type { LessonEvent } from './lesson-events.js';
import { streamLiveLesson } from './lesson-stream.js';

type Stage = 'facts' | 'requested' | 'returned' | 'validated';
type Receipt = Exclude<LessonEvent, { type: 'complete' | 'failed' }>;

function control<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing Retail Analyst control: ${selector}`);
  return element;
}

const runButton = control<HTMLButtonElement>('#run-analysis');
const stopButton = control<HTMLButtonElement>('#stop-analysis');
const mode = control<HTMLSelectElement>('#analyst-mode');
const modeNote = control('#mode-note');
const status = control('#analysis-status');
const hostFacts = control('#host-facts');
const revealButton = control<HTMLButtonElement>('#reveal-advice');
const adviceResult = control('#advice-result');
const hypotheses = control('#hypotheses');
const stageTitle = control('#stage-title');
const stageDescription = control('#stage-description');
const stageCode = control('#stage-code');
const modelInput = control<HTMLDetailsElement>('#model-input');
const modelInputContent = control('#model-input-content');
const stageButtons = document.querySelectorAll<HTMLButtonElement>('[data-stage]');

const receipts = new Map<Stage, Receipt>();
let autoSelectStage = true;
let controller: AbortController | undefined;
let advisory: Advisory | undefined;
let run = 0;
let activeMode: 'Scripted' | 'Live local model' = 'Scripted';

const runLabel = () => `Run #${run} · ${activeMode}`;

function labelMode() {
  modeNote.textContent =
    mode.value === 'live'
      ? 'One real call to the configured loopback model. No cloud fallback.'
      : import.meta.env.DEV
        ? 'Scripted mode does not call a model server.'
        : 'Scripted mode runs here. Use pnpm examples for live local inference.';
}

function addFact(label: string, value: string) {
  const row = document.createElement('div');
  row.className = 'data-row';
  const term = document.createElement('dt');
  term.className = 'data-label';
  term.textContent = label;
  const detail = document.createElement('dd');
  detail.className = 'data-value';
  detail.textContent = value;
  row.append(term, detail);
  hostFacts.append(row);
}

function showFacts({ increase, weather }: Evidence) {
  const before = increase.amount_before_increase;
  const after = increase.amount_after_increase;
  addFact('Spike date', increase.date);
  addFact('Units sold', `${before} → ${after}`);
  addFact(
    'Increase',
    `(${after} − ${before}) ÷ ${before} × 100 = ${increase.percentage_increase}%`
  );
  addFact('Weather on that date', weather.conditions.main);
  if (weather.conditions.special_event) addFact('Recorded event', weather.conditions.special_event);
}

function selectStage(stage?: Stage) {
  const receipt = stage && receipts.get(stage);
  for (const button of stageButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.stage === stage));
  }
  modelInput.hidden = true;
  modelInput.open = false;
  modelInputContent.textContent = '';
  let title = 'What is Actor-Web doing?';
  let description = 'Run the lesson, then select an observed stage to inspect its API.';
  let code = '';
  switch (receipt?.type) {
    case 'facts':
      title = 'Application code: read and calculate';
      description =
        'The host reads fixtures, runs deterministic policy, and prepares evidence before the agent starts. The model does none of this work.';
      code =
        'data.readSales(productId, signal)\nprepareSales(productId, rows)\ndata.readWeather(increase.date, signal)';
      break;
    case 'requested':
      title = 'Actor-Web: start one bounded advisory session';
      description = `${receipt.provider} · ${receipt.model} · ${receipt.tools.length} application tools. Actor-Web runs the agent actor and dispatches the request to the injected provider.`;
      code =
        'const agent = createAgent({ spec, provider, grants: [], encodeTask, limits, trace });\nconst handle = agent.start(facts, { signal, evidence });\n// Trace: model.requested';
      if (receipt.system || receipt.assignment) {
        modelInput.hidden = false;
        modelInputContent.textContent = `System instructions\n${receipt.system ?? 'Not captured'}\n\nUser evidence (JSON)\n${receipt.assignment ?? 'Not captured'}`;
      }
      break;
    case 'returned':
    case 'provider-failed':
      title =
        receipt.type === 'returned'
          ? 'Provider: candidate received'
          : 'Provider: no usable candidate';
      description =
        receipt.type === 'returned'
          ? `Call ${receipt.callId} returned in ${receipt.durationMs} ms. A returned response is not yet accepted advice.`
          : `Call ${receipt.callId} failed after ${receipt.durationMs} ms (${receipt.code}). There is no fallback or accepted advice.`;
      if (receipt.upstreamStatus !== undefined) {
        description = `Upstream HTTP ${receipt.upstreamStatus}. ${description}`;
      } else if (activeMode === 'Live local model') {
        description = `No upstream HTTP status was received. ${description}`;
      }
      code = receipt.type === 'returned' ? '// Trace: model.returned' : '// Trace: model.failed';
      break;
    case 'validated':
      title = receipt.passed ? 'Host validation: passed' : 'Host validation: rejected';
      description = `Validator ${receipt.validator}@${receipt.revision} checks JSON shape and evidence references. That does not prove a hypothesis.`;
      code = 'const advisory = await handle.validateOutput();\n// Trace: output.validated';
      break;
  }
  stageTitle.textContent = title;
  stageDescription.textContent = description;
  stageCode.hidden = !code;
  stageCode.textContent = code;
}

function project(event: LessonEvent) {
  if (event.type === 'complete') {
    advisory = event.advisory;
    revealButton.disabled = false;
    status.textContent = `${runLabel()} · Complete · ${event.modelCalls} provider call · ${event.toolCalls} application tool calls.`;
    return;
  }
  if (event.type === 'failed') {
    status.textContent = `${runLabel()} · Failed: ${event.message}`;
    return;
  }
  if (event.type === 'facts') showFacts(event.facts);
  const stage = event.type === 'provider-failed' ? 'returned' : event.type;
  const progress = {
    facts: 'Host facts are ready.',
    requested: 'Actor-Web is waiting for the provider.',
    returned:
      event.type === 'provider-failed'
        ? 'The provider call failed.'
        : 'Candidate received; checking the output.',
    validated:
      event.type === 'validated' && event.passed
        ? 'Output validation passed.'
        : 'Output validation rejected the candidate.',
  };
  status.textContent = `${runLabel()} · ${progress[stage]}`;
  receipts.set(stage, event);
  for (const button of stageButtons) {
    if (button.dataset.stage === stage) {
      button.disabled = false;
      button.dataset.observed = '';
    }
  }
  if (autoSelectStage) selectStage(stage);
}

mode.addEventListener('change', labelMode);
for (const button of stageButtons) {
  button.addEventListener('click', () => {
    autoSelectStage = false;
    selectStage(button.dataset.stage as Stage);
  });
}
stopButton.addEventListener('click', () => {
  controller?.abort();
  stopButton.disabled = true;
  status.textContent = `${runLabel()} · Stopping…`;
});

runButton.addEventListener('click', async () => {
  if (controller) return;
  const current = new AbortController();
  const live = mode.value === 'live';
  controller = current;
  run++;
  activeMode = live ? 'Live local model' : 'Scripted';
  mode.disabled = runButton.disabled = true;
  stopButton.disabled = false;
  revealButton.disabled = true;
  advisory = undefined;
  hostFacts.replaceChildren();
  hypotheses.replaceChildren();
  adviceResult.hidden = true;
  receipts.clear();
  autoSelectStage = true;
  for (const button of stageButtons) {
    button.disabled = true;
    delete button.dataset.observed;
  }
  selectStage();
  status.textContent = `${runLabel()} · Preparing the analyzer…`;

  // Pace only the presentation. Evidence and provider dispatch are never delayed by the UI.
  let playback = Promise.resolve();
  let projectionFailed = false;
  const observe = (event: LessonEvent) => {
    playback = playback
      .then(async () => {
        if (current.signal.aborted || projectionFailed) return;
        project(event);
        if (event.type !== 'complete' && event.type !== 'failed') {
          await new Promise((resolve) => window.setTimeout(resolve, 600));
        }
      })
      .catch(() => {
        projectionFailed = true;
      });
  };
  try {
    if (live) await streamLiveLesson(observe, current.signal);
    else {
      const { runScriptedLesson } = await import('./lesson-run.js').catch(() => {
        throw new Error('Could not load the scripted analyzer. Reload this page and try again.');
      });
      await runScriptedLesson(observe, current.signal);
    }
  } catch (error) {
    observe({
      type: 'failed',
      message: error instanceof Error ? error.message : 'The analysis did not complete.',
    });
  } finally {
    await playback;
    if (current.signal.aborted) {
      status.textContent = `${runLabel()} · Stopped. Unreviewed output is not shown.`;
    } else if (projectionFailed) {
      status.textContent = `${runLabel()} · Failed: Could not display the lesson events.`;
    }
    controller = undefined;
    runButton.textContent = 'Run again';
    mode.disabled = runButton.disabled = false;
    stopButton.disabled = true;
  }
});

revealButton.addEventListener('click', () => {
  if (!advisory || revealButton.disabled) return;
  if (advisory.hypotheses.length === 0) {
    const item = document.createElement('li');
    item.className = 'note-item';
    item.textContent = 'The advisor returned no hypotheses.';
    hypotheses.append(item);
  }
  for (const hypothesis of advisory.hypotheses) {
    const item = document.createElement('li');
    item.className = 'note-item';
    const explanation = document.createElement('p');
    explanation.textContent = hypothesis.explanation;
    const evidence = document.createElement('small');
    evidence.textContent = `Cites: ${hypothesis.evidence.join(', ')}`;
    item.append(explanation, evidence);
    hypotheses.append(item);
  }
  adviceResult.hidden = false;
  revealButton.disabled = true;
});

mode.options[1].disabled = !import.meta.env.DEV;
mode.disabled = runButton.disabled = false;
labelMode();
