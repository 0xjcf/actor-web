import assert from 'node:assert/strict';
import { runAssignment, runEmbedded } from './packed-worker-app.mjs';

assert.equal(await runEmbedded(), 'worker');
assert.equal(await runAssignment(), 'reviewed');
