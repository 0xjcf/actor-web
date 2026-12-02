import type { PingPongStep } from './run.js';

type Playback = 'idle' | 'loading' | 'playing' | 'paused' | 'complete' | 'failed';

const STEP_INTERVAL_MS = 1200;
const positions = { Ping: '16.6667%', Host: '50%', Pong: '83.3333%' };
const status = document.querySelector('#lesson-status');
const trace = document.querySelector('#message-trace');
const lane = document.querySelector('#message-lane');
const participants = document.querySelectorAll<HTMLElement>('[data-actor]');
const play = document.querySelector<HTMLButtonElement>('#play-lesson');
const step = document.querySelector<HTMLButtonElement>('#step-lesson');

if (!status || !trace || !lane || !play || !step) {
  throw new Error('The Ping/Pong lesson is missing its controls.');
}

let playback: Playback = 'idle';
let run = 0;
let shown = 0;
let messages: PingPongStep[] = [];
let timer: number | undefined;
let failure = '';
let reloadOnRetry = false;

const render = () => {
  const labels: Record<Playback, string> = {
    idle: 'Play exchange',
    loading: 'Preparing…',
    playing: 'Pause',
    paused: 'Resume',
    complete: 'Run again',
    failed: reloadOnRetry ? 'Reload page' : 'Retry',
  };
  play.textContent = labels[playback];
  play.disabled = playback === 'loading';
  step.textContent = playback === 'complete' ? 'Reset' : 'Next message';
  step.disabled = playback === 'loading' || playback === 'playing' || reloadOnRetry;

  switch (playback) {
    case 'idle':
      status.textContent = 'Ready. Play the exchange or move one message at a time.';
      break;
    case 'loading':
      status.textContent = `Run #${run} · Preparing the local exchange…`;
      break;
    case 'playing':
    case 'paused':
      status.textContent = `Run #${run} · Message ${shown} of ${messages.length}${playback === 'paused' ? ' · Paused' : ''}.`;
      break;
    case 'complete':
      status.textContent = `Run #${run} complete · ${shown} messages. The local actor system stopped.`;
      break;
    case 'failed':
      status.textContent = `Run #${run} failed: ${failure}${reloadOnRetry ? ' Reload the page and try again.' : ''}`;
      break;
  }
};

const showNext = () => {
  const next = messages[shown];
  if (!next) return;
  const { from, to, message, operation } = next;

  for (const participant of participants) {
    const actor = participant.dataset.actor;
    participant.dataset.route = actor === from ? 'sender' : actor === to ? 'recipient' : '';
  }

  const token = document.createElement('code');
  token.className = 'ping-pong-token';
  token.textContent = message;
  token.style.setProperty('--message-from', positions[from]);
  token.style.setProperty('--message-to', positions[to]);
  lane.replaceChildren(token);

  const item = document.createElement('li');
  item.className = 'event-item';
  item.setAttribute('aria-current', 'step');
  const code = document.createElement('code');
  code.textContent = message;
  const call = document.createElement('code');
  call.className = 'ping-pong-operation';
  call.textContent = operation;
  item.append(`${from} → ${to}: `, code, call);
  trace.lastElementChild?.removeAttribute('aria-current');
  trace.append(item);
  shown++;

  if (shown === messages.length) playback = 'complete';
  render();
  if (playback === 'playing') scheduleNext();
};

function scheduleNext() {
  timer = window.setTimeout(showNext, STEP_INTERVAL_MS);
}

const clearExchange = () => {
  shown = 0;
  messages = [];
  trace.replaceChildren();
  lane.replaceChildren();
  for (const participant of participants) delete participant.dataset.route;
};

const start = async (autoplay: boolean) => {
  playback = 'loading';
  run++;
  clearExchange();
  render();

  try {
    reloadOnRetry = true;
    const { runPingPong } = await import('./run.js');
    reloadOnRetry = false;
    // Pace the display, not the actor runtime. Pausing never leaves actors running.
    await runPingPong((message) => messages.push(message));
    playback = autoplay ? 'playing' : 'paused';
    showNext();
  } catch (error) {
    failure = error instanceof Error ? error.message : 'Unknown error.';
    playback = 'failed';
    render();
  }
};

play.addEventListener('click', () => {
  if (playback === 'loading') return;
  // A failed module fetch can be cached for the lifetime of this page.
  if (reloadOnRetry) {
    window.location.reload();
  } else if (playback === 'playing') {
    window.clearTimeout(timer);
    playback = 'paused';
    render();
  } else if (playback === 'paused') {
    playback = 'playing';
    showNext();
  } else {
    void start(true);
  }
});

step.addEventListener('click', () => {
  if (playback === 'paused') {
    showNext();
  } else if (playback === 'complete') {
    clearExchange();
    playback = 'idle';
    render();
  } else if (!step.disabled) {
    void start(false);
  }
});

render();
