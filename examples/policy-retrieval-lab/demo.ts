import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  deterministicEmbedderFromFeatures,
  type Embed,
  openLocalEmbeddings,
} from './embeddings.js';
import { type EvalReport, evaluateIndex } from './evaluate.js';
import { corpusVersion, documents, labeledQueries } from './fixtures.js';
import { buildOfflineIndex } from './pipeline.js';
import { fileIndexStore } from './store.js';

const usage =
  'Usage: policy-retrieval-lab [--evaluate] [--summary] [--index <dir>] [--keep-index] [--embeddings]';

export type LabReport = EvalReport & {
  readonly index: {
    readonly reloaded: true;
    readonly chunks: number;
    readonly kept: boolean;
  };
};

export type LabEnvironment = {
  readonly POLICY_LAB_EMBEDDING_URL?: string;
  readonly POLICY_LAB_EMBEDDING_MODEL?: string;
};

export function formatLabSummary(report: LabReport): string {
  const recall = (value: number | null) => (value === null ? 'n/a' : value.toFixed(2));
  const [lexical, dense] = report.modes;
  const differed =
    lexical && dense
      ? lexical.cases.filter((row, index) => row.hits[0]?.id !== dense.cases[index]?.hits[0]?.id)
          .length
      : 0;
  return [
    'Retrieval quality lab',
    '=====================',
    `Corpus ${report.corpusVersion} reloaded (${report.index.chunks} chunks).`,
    `Embedding ${report.embedding}. k=${report.k}. No model call.`,
    ...report.modes.map(
      (mode) =>
        `${mode.mode}: authorized recall@${report.k} ${recall(mode.meanAuthorizedRecallAtK)}, unauthorized ${mode.unauthorizedHits}, ${mode.passed ? 'passed' : 'failed'}`
    ),
    `First hit differed on ${differed} of ${lexical?.cases.length ?? 0} cases.`,
    report.passed
      ? 'Gates passed. Denial cases returned no unauthorized hits. No refund was issued.'
      : 'Gates failed.',
  ].join('\n');
}

export async function runRetrievalLab(
  args: readonly string[],
  options: {
    readonly fetch?: typeof globalThis.fetch;
    readonly env?: LabEnvironment;
    readonly indexDirectory?: string;
  } = {}
): Promise<{ readonly report?: LabReport; readonly summary: string; readonly exitCode: number }> {
  const flags = ['--evaluate', '--summary', '--keep-index', '--embeddings', '--index'];
  const indexFlag = args.indexOf('--index');
  const indexValue = indexFlag >= 0 ? args[indexFlag + 1] : undefined;
  if (
    args.some((arg, index) => (index === indexFlag + 1 ? false : !flags.includes(arg))) ||
    (indexFlag >= 0 && (!indexValue || indexValue.startsWith('--'))) ||
    args.filter((arg) => arg === '--index').length > 1
  ) {
    throw new Error(usage);
  }
  const built = buildOfflineIndex(corpusVersion, documents);
  if (built.status === 'rejected') {
    return { summary: `Ingestion rejected: ${built.code}`, exitCode: 1 };
  }
  const ownedDirectory =
    options.indexDirectory ??
    (indexValue ? undefined : await mkdtemp(path.join(tmpdir(), 'policy-retrieval-lab-')));
  const directory = options.indexDirectory ?? indexValue ?? ownedDirectory;
  if (!directory) return { summary: 'Index directory missing.', exitCode: 1 };
  const keep = Boolean(options.indexDirectory || indexValue || args.includes('--keep-index'));
  try {
    const saved = await fileIndexStore(directory).save(built.snapshot);
    if (saved.status === 'failed') return { summary: saved.code, exitCode: 1 };
    const loaded = await fileIndexStore(directory).load();
    if (loaded.status !== 'loaded') {
      return { summary: loaded.status === 'missing' ? 'INDEX_MISSING' : loaded.code, exitCode: 1 };
    }
    if (loaded.snapshot.corpusVersion !== corpusVersion) {
      return { summary: 'VERSION_MISMATCH', exitCode: 1 };
    }
    let embed: Embed = deterministicEmbedderFromFeatures(loaded.snapshot.embedding.features);
    if (args.includes('--embeddings')) {
      const endpoint = options.env?.POLICY_LAB_EMBEDDING_URL;
      const model = options.env?.POLICY_LAB_EMBEDDING_MODEL;
      if (!endpoint || !model)
        throw new Error(
          'Set POLICY_LAB_EMBEDDING_URL and POLICY_LAB_EMBEDDING_MODEL for --embeddings.'
        );
      const opened = openLocalEmbeddings(endpoint, model, options.fetch);
      if (opened.status === 'rejected') return { summary: opened.code, exitCode: 1 };
      embed = opened.embed;
    }
    const evaluated = await evaluateIndex(
      loaded.snapshot,
      labeledQueries,
      embed,
      new AbortController().signal
    );
    if (evaluated.status === 'failed') return { summary: evaluated.code, exitCode: 1 };
    const report: LabReport = {
      ...evaluated.report,
      index: { reloaded: true, chunks: loaded.snapshot.chunks.length, kept: keep },
    };
    return {
      report,
      summary: formatLabSummary(report),
      exitCode: report.passed ? 0 : 1,
    };
  } finally {
    if (ownedDirectory && !keep) await rm(ownedDirectory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { POLICY_LAB_EMBEDDING_URL, POLICY_LAB_EMBEDDING_MODEL } = process.env;
    const { report, summary, exitCode } = await runRetrievalLab(process.argv.slice(2), {
      env: { POLICY_LAB_EMBEDDING_URL, POLICY_LAB_EMBEDDING_MODEL },
    });
    if (process.argv.includes('--summary') || !report) console.log(summary);
    else console.log(JSON.stringify(report));
    process.exitCode = exitCode;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Retrieval lab failed.');
    process.exitCode = 1;
  }
}
