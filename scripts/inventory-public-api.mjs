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
import {
  columns,
  compareCheckout,
  comparePrimaryValues,
  surfaceKey,
} from './public-api-baseline.mjs';

const require = createRequire(import.meta.url);
const mode = process.argv[2];
assert.ok(
  process.argv.length === 3 && (mode === '--check' || !mode.startsWith('-')),
  'Pass --check or the path of an installed, trusted npm consumer.'
);
const manifest = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const applicationApi = JSON.parse(readFileSync('docs/application-api.json', 'utf8'));
const local = readdirSync('packages').map((name) => resolve('packages', name));
const packages = local.filter(
  (dir) => existsSync(join(dir, 'package.json')) && !manifest(dir).private
);

// The version-controlled baseline, not this label, authorizes each export.
const roles = {
  '@actor-web/runtime': [
    'public-contract',
    'Portable actor behavior, messaging, tools and lifecycle',
  ],
  '@actor-web/runtime/topology': ['public-contract', 'Topology and descriptor contracts'],
  '@actor-web/runtime/source': ['extension', 'Ref-backed sources and observers'],
  '@actor-web/runtime/browser': ['extension', 'Gateway clients and browser/worker hosts'],
  '@actor-web/runtime/node': ['extension', 'Server, gateway and provider host adapters'],
  '@actor-web/runtime/transport': [
    'extension',
    'Transport authoring, routing, discovery and telemetry',
  ],
  '@actor-web/runtime/execution': [
    'extension',
    'Execution admission, receipts, delivery and checkpoint contracts',
  ],
  '@actor-web/runtime/event-sourcing': ['extension', 'Event stores and projections'],
  '@actor-web/runtime/definition': ['extension', 'Structural machine definition validation'],
  '@actor-web/agent': ['public-contract', 'Hosted assignment, tracing and provider contracts'],
  '@actor-web/agent/runner': ['extension', 'Raw assignment executor'],
  '@actor-web/agent/portable': ['extension', 'Host-independent spec and runner binding'],
  '@actor-web/agent/loop': ['extension', 'Host-driven agent actor and tool registry'],
  '@actor-web/agent/zod': ['extension', 'Structured validation adapters'],
  '@actor-web/agent/terminal': ['extension', 'Terminal trace reporting'],
  '@actor-web/cli': ['operator', 'Programmatic runtime host or operator binary'],
  '@actor-web/lattice': ['extension', 'Artifact coordination'],
  '@actor-web/labs-mesh': ['experimental', 'Mesh membership, directory and routing'],
  '@actor-web/testing': ['testing', 'Consumer tests and adapter conformance'],
};
function recommend(entry, name, kind) {
  if (kind !== 'type' && applicationApi[entry]?.includes(name))
    return ['primary', 'Canonical application import'];
  return roles[entry] ?? ['unreviewed', 'New entry; review the supported consumer task'];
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
    for (;;) {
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
    return {
      pkg: pkg.name,
      entry,
      name,
      kind,
      origin: `dist/${origin}`,
      policy: recommend(entry, name, kind),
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
      policy: recommend(pkg.name, name, 'binary'),
    });
  }
  return { rows, versions };
}

const checkout = await measure(packages);
if (mode === '--check') {
  const baseline = 'docs/public-api-inventory.csv';
  const diff = [
    ...compareCheckout(readFileSync(baseline, 'utf8'), checkout.rows),
    ...comparePrimaryValues(applicationApi, checkout.rows),
  ];
  if (diff.length) {
    console.error(
      `Public API differs from the reviewed inventory or canonical imports:\n${diff.join('\n')}`
    );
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
      'Published only; consult the breaking import migration guide',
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
