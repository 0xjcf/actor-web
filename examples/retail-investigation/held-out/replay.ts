import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalJson,
  type HeldOutPricing,
  parseHeldOutCapture,
  scorecardInvariantError,
  scoreHeldOutCapture,
} from './rubric.js';

const valueFlags = new Set([
  '--capture',
  '--expect',
  '--input-usd-per-million',
  '--output-usd-per-million',
]);

export type ReplayResult = { exitCode: number; stdout: string; stderr: string };

function fail(code: string, message: string): ReplayResult {
  return { exitCode: 1, stdout: '', stderr: `${JSON.stringify({ ok: false, code, message })}\n` };
}

function resolveDefault(name: string): string {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const candidates = [
    resolve(process.cwd(), name),
    resolve(here, name),
    resolve(here, '..', name),
    resolve(here, '../..', name),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

function integerFlag(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

export function runReplay(args: readonly string[]): ReplayResult {
  let capturePath = resolveDefault('held-out/v1/capture.json');
  let expectPath = resolveDefault('held-out/v1/expected-scorecard.json');
  let print = false;
  let inputPrice: number | undefined;
  let outputPrice: number | undefined;
  let captureOverridden = false;
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--print') {
      print = true;
      continue;
    }
    if (!valueFlags.has(flag)) return fail('UNKNOWN_OPTION', `Unknown option ${flag}.`);
    const value = args[index + 1];
    if (!value || value.startsWith('--')) return fail('MISSING_VALUE', `${flag} requires a value.`);
    index++;
    if (flag === '--capture') {
      capturePath = resolve(process.cwd(), value);
      captureOverridden = true;
    } else if (flag === '--expect') expectPath = resolve(process.cwd(), value);
    else if (flag === '--input-usd-per-million') {
      inputPrice = integerFlag(value);
      if (inputPrice === undefined)
        return fail('INVALID_PRICING', `${flag} must be a nonnegative integer.`);
    } else {
      outputPrice = integerFlag(value);
      if (outputPrice === undefined)
        return fail('INVALID_PRICING', `${flag} must be a nonnegative integer.`);
    }
  }
  if ((inputPrice === undefined) !== (outputPrice === undefined)) {
    return fail('PRICING_INCOMPLETE', 'Supply both USD-per-million prices, or neither.');
  }
  const pricing: HeldOutPricing | null =
    inputPrice === undefined || outputPrice === undefined
      ? null
      : { currency: 'USD', inputUsdPerMillion: inputPrice, outputUsdPerMillion: outputPrice };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(capturePath, 'utf8'));
  } catch {
    return fail('CAPTURE_UNREADABLE', `Could not read capture ${capturePath}.`);
  }
  const parsed = parseHeldOutCapture(raw);
  if (!parsed.ok) return fail(parsed.code, parsed.message);
  const scored = scoreHeldOutCapture(parsed.capture, pricing ?? parsed.capture.pricing);
  if (!scored.ok) return fail(scored.code, scored.message);
  const invariant = scorecardInvariantError(scored.scorecard, parsed.capture);
  if (invariant) return fail('SCORECARD_INVARIANT', invariant);
  const stdout = `${JSON.stringify(scored.scorecard, null, 2)}\n`;
  if (print || (captureOverridden && !args.includes('--expect')))
    return { exitCode: 0, stdout, stderr: '' };
  let expected: unknown;
  try {
    expected = JSON.parse(readFileSync(expectPath, 'utf8'));
  } catch {
    return fail('EXPECTATION_UNREADABLE', `Could not read expected scorecard ${expectPath}.`);
  }
  if (canonicalJson(scored.scorecard) !== canonicalJson(expected)) {
    return {
      exitCode: 1,
      stdout,
      stderr: `${JSON.stringify({
        ok: false,
        code: 'SCORECARD_MISMATCH',
        message: 'Replay scorecard does not match the held-out gate.',
      })}\n`,
    };
  }
  return { exitCode: 0, stdout, stderr: '' };
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invoked) {
  const result = runReplay(process.argv.slice(2));
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}
