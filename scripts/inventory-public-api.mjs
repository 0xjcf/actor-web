/**
 * From the workspace root after `pnpm build`, point this at a separate npm
 * consumer with all six published packages installed at the desired versions:
 * node scripts/inventory-public-api.mjs <consumer-dir> > candidate.csv
 * `--check` instead compares built checkout names/kinds to the reviewed CSV.
 *
 * One row per (public import path, exported name), plus manifest binaries.
 * Blank kind = absent at that version. Re-exports count on each import path.
 * Types and values are measured; the recommendation column is editorial.
 * This is not a signature/semver diff or an inventory of network endpoints.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { columns, compareCheckout, surfaceKey } from './public-api-baseline.mjs';

const require = createRequire(import.meta.url);
const mode = process.argv[2];
assert.ok(
  process.argv.length === 3 && (mode === '--check' || !mode.startsWith('-')),
  'Pass --check or the path of an installed, trusted npm consumer.'
);
const manifest = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const local = readdirSync('packages').map((name) => resolve('packages', name));
const packages = local.filter(
  (dir) => existsSync(join(dir, 'package.json')) && !manifest(dir).private
);

// Proposed dispositions, not current export restrictions. Prefer conservative
// extension status over removal where a consumer contract has not been ruled out.
function recommend(entry, name, module, deprecated, kind) {
  if (kind === 'binary') return ['operator', 'CLI host; not another actor programming model'];
  if (deprecated) return ['compatibility', deprecated];
  if (
    /^testing\/(embedded-runtime-host|event-collector|timer-test-utils)/.test(module) ||
    name === 'createTestTimerBehavior'
  ) {
    return ['move-to-testing', 'Offer from a test entry; retain the old import during migration'];
  }
  if (
    /^(actor-event-bus|actor-instance|actor-symbols|machine-registry|auto-publishing|otp-message-plan-processor|messaging\/request-response|context-actor|machine-actor|stateless-actor)$/.test(
      module
    ) ||
    /^(LATTICE_ACTOR_META|LATTICE_DEPENDENCIES_META|stableStringify|UnifiedActorBuilder|(?:Template|TemplateContext|TemplateMachine|Context|Machine)BehaviorBuilder)$/.test(
      name
    )
  ) {
    return [
      'internal-candidate',
      'Implementation machinery; audit consumers before removing the named export',
    ];
  }
  if (entry === '@actor-web/labs-mesh')
    return ['experimental', 'Opt-in mesh extension; not a core runtime guarantee'];
  if (entry === '@actor-web/cli') {
    return /^(package-info|host\/load-module)$/.test(module) || name === 'splitExecScript'
      ? ['internal-candidate', 'Loader, parser or metadata plumbing; keep the host facade']
      : ['operator', 'Supported programmatic host or operator contract'];
  }
  if (entry === '@actor-web/testing')
    return ['testing', 'Test or conformance surface, not application setup'];
  if (entry === '@actor-web/lattice') return ['extension', 'Opt-in artifact coordination'];
  if (entry === '@actor-web/agent') {
    return module === 'trace' || (module === 'agent-loop' && name !== 'ActorAgentLlmProvider')
      ? [
          'extension',
          'Low-level provider/loop or opt-in trace contract; not another hosted agent API',
        ]
      : ['application', 'Hosted agent, provider, or directly associated contract'];
  }
  if (entry.startsWith('@actor-web/agent/'))
    return ['extension', 'Custom runner, portable spec, schema, or terminal integration'];
  if (entry.endsWith('/topology') || entry.endsWith('/source'))
    return ['public-contract', 'Canonical topology DSL or ref-backed source contract'];
  if (entry.endsWith('/event-sourcing') || entry.endsWith('/definition'))
    return ['extension', 'Opt-in domain-specific entry point'];
  if (/^(actor|node|supervisor|defineTopology)$/.test(name) && entry === '@actor-web/runtime') {
    return [
      'prefer-specialized-entry',
      'Document @actor-web/runtime/topology as the complete DSL, including tool',
    ];
  }
  if (module === 'integration/actor-source')
    return ['prefer-specialized-entry', 'Document @actor-web/runtime/source for adapters'];
  if (
    /^(defineBehavior|defineFSM|startRuntime|createActorSystem|createReadModelClient|createClient|serveNode|startNode|serveHttp|ActorRequest|ActorRef|ActorMessage|ActorBehavior|ActorSystem|StartedLocalRuntime)$/.test(
      name
    )
  ) {
    return ['application', 'Actor authoring, ownership, hosting or consumption'];
  }
  if (
    /^(agent-execution-contract|actor-tool-delivery|runtime-transport-|node-provider-|node-session-)/.test(
      module
    )
  ) {
    return [
      'specialize',
      'Keep needed host/provider/transport contracts public behind a focused entry; do not teach as root API',
    ];
  }
  if (
    /^(actor-web-client|actor-web-source|actor-ref|topology|serve-actor-web-|start-actor-web-node|request-reply|unified-actor-builder)/.test(
      module
    )
  ) {
    return ['public-contract', 'Type or factory supporting actors, clients or hosts'];
  }
  return ['extension', 'Keep available for advanced consumers; not required in getting started'];
}

function declarations(program, file, entry, dir, pkg) {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file);
  assert.ok(source, `Missing declaration: ${file}`);
  const symbols = checker.getExportsOfModule(checker.getSymbolAtLocation(source));
  assert.ok(symbols.length, `No declared exports for ${entry} in ${file}`);
  return symbols.map((symbol) => {
    const name = symbol.name;
    let target = symbol;
    let deprecated = '';
    for (;;) {
      const tag = target.getJsDocTags(checker).find((tag) => tag.name === 'deprecated');
      if (tag && !deprecated)
        deprecated = ts.displayPartsToString(tag.text) || 'Deprecated in declarations';
      if (!(target.flags & ts.SymbolFlags.Alias)) break;
      target = checker.getImmediateAliasedSymbol(target);
      assert.ok(target, `Unresolved alias ${entry}:${name}`);
    }
    const value =
      Boolean(target.flags & ts.SymbolFlags.Value) && !checker.getTypeOnlyAliasDeclaration(symbol);
    const kind = value ? (target.flags & ts.SymbolFlags.Type ? 'value+type' : 'value') : 'type';
    const declaration = target.declarations?.[0];
    assert.ok(declaration, `Unresolved ${entry}:${name}`);
    const origin = relative(join(dir, 'dist'), declaration.getSourceFile().fileName);
    const module = origin.replace(/\.d\.(c|m)?ts$/, '');
    return {
      pkg: pkg.name,
      entry,
      name,
      kind,
      origin: `dist/${origin}`,
      policy: recommend(entry, name, module, deprecated, kind),
    };
  });
}

async function measure(dirs) {
  const entries = [];
  const bins = [];
  const versions = new Map();
  for (const dir of dirs) {
    const pkg = manifest(dir);
    versions.set(pkg.name, pkg.version);
    for (const [subpath, exp] of Object.entries(pkg.exports)) {
      const entry = pkg.name + subpath.slice(1);
      // Never pass a new browser/development/etc. branch without measuring it.
      assert.ok(
        (subpath === '.' || subpath.startsWith('./')) &&
          !subpath.includes('*') &&
          Object.keys(exp).every((key) => ['types', 'import', 'require'].includes(key)) &&
          [exp.import, exp.require].every(
            (branch) =>
              typeof branch === 'string' ||
              (branch && Object.keys(branch).every((key) => ['types', 'default'].includes(key)))
          ),
        `Unsupported exports map for ${entry}; extend the public API check before releasing.`
      );
      const file = join(dir, exp.types ?? exp.import.types);
      const cjsFile = join(dir, exp.types ?? exp.require.types);
      entries.push({ pkg, dir, entry, exp, file, cjsFile });
    }
    for (const [name, target] of Object.entries(pkg.bin ?? {})) {
      assert.ok(statSync(join(dir, target)).isFile(), `Missing binary: ${pkg.name}:${name}`);
      bins.push({ pkg, name, target });
    }
  }
  const program = ts.createProgram(
    [...new Set(entries.flatMap(({ file, cjsFile }) => [file, cjsFile]))],
    {
      module: ts.ModuleKind.NodeNext,
      target: ts.ScriptTarget.ESNext,
      skipLibCheck: true,
    }
  );
  const rows = new Map();
  for (const { pkg, dir, entry, exp, file, cjsFile } of entries) {
    const declared = declarations(program, file, entry, dir, pkg);
    if (cjsFile !== file) {
      const kinds = (items) => new Map(items.map(({ name, kind }) => [name, kind]));
      assert.deepEqual(
        kinds(declarations(program, cjsFile, entry, dir, pkg)),
        kinds(declared),
        `CJS vs ESM declarations: ${entry}`
      );
    }
    const esm = await import(pathToFileURL(join(dir, exp.import.default ?? exp.import)));
    const cjs = require(join(dir, exp.require.default ?? exp.require));
    const values = Object.keys(esm).sort();
    assert.deepEqual(
      Object.keys(cjs)
        .filter((k) => k !== '__esModule')
        .sort(),
      values,
      `CJS vs ESM values: ${entry}`
    );
    const declaredValues = declared.filter(({ kind }) => kind !== 'type').map(({ name }) => name);
    assert.deepEqual(declaredValues.sort(), values, `Declarations vs JS: ${entry}`);
    for (const row of declared) rows.set(surfaceKey(entry, row.name, row.kind), row);
  }
  for (const { pkg, name, target } of bins) {
    rows.set(surfaceKey(pkg.name, name, 'binary'), {
      pkg: pkg.name,
      entry: pkg.name,
      name,
      kind: 'binary',
      origin: target,
      policy: recommend(pkg.name, name, '', '', 'binary'),
    });
  }
  return { rows, versions };
}

const checkout = await measure(packages);
if (mode === '--check') {
  const baseline = 'docs/public-api-inventory.csv';
  const diff = compareCheckout(readFileSync(baseline, 'utf8'), checkout.rows);
  if (diff.length) {
    console.error(`Public API differs from ${baseline}:\n${diff.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log(`Public API matches ${baseline} (${checkout.rows.size} exports and binaries).`);
  }
} else {
  const released = packages.map((dir) => resolve(mode, 'node_modules', manifest(dir).name));
  printInventory(checkout, await measure(released));
}

function printInventory(checkout, npm) {
  const csv = (cells) => cells.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(',');
  console.log(csv(columns));
  for (const key of [...new Set([...checkout.rows.keys(), ...npm.rows.keys()])].sort()) {
    const current = checkout.rows.get(key);
    const published = npm.rows.get(key);
    const row = current ?? published;
    const policy = current?.policy ?? [
      'release-only',
      'Absent from checkout; document or restore a compatible migration before release',
    ];
    console.log(
      csv([
        row.entry,
        row.name,
        checkout.versions.get(row.pkg),
        current?.kind ?? '',
        npm.versions.get(row.pkg),
        published?.kind ?? '',
        row.origin,
        ...policy,
      ])
    );
  }
}
