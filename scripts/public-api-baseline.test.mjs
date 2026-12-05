import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { columns, compareCheckout, comparePrimaryValues } from './public-api-baseline.mjs';

const csv = (...records) =>
  [columns, ...records]
    .map((record) => record.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(','))
    .join('\r\n');
const row = (name, kind, note = '', entry = 'fixture') => [
  entry,
  name,
  '1.0.0',
  kind,
  '0.1.0',
  'type',
  'dist/index.d.ts',
  'extension',
  note,
];

test('compares only checkout facts, not release-only names, notes, or tiers', () => {
  const baseline = csv(row('Item', 'type', 'Review "this",\nthen decide.'), row('Old', ''));
  assert.deepEqual(compareCheckout(baseline, new Map([['fixture:Item', { kind: 'type' }]])), []);
  assert.throws(
    () => compareCheckout(csv(row('A', 'type'), row('A', 'type')), new Map()),
    /Duplicate/
  );
  assert.throws(() => compareCheckout(baseline.slice(0, -1), new Map()), /Malformed inventory/);
});

test('primary values must exist on their owning entry and nowhere else', () => {
  const policy = { fixture: ['run'] };
  const canonical = { entry: 'fixture', name: 'run', kind: 'value' };
  const rows = new Map([['fixture:run', canonical]]);
  assert.deepEqual(comparePrimaryValues(policy, rows), []);
  rows.set('fixture:run', { ...canonical, kind: 'type' });
  rows.set('fixture/other:run', { ...canonical, entry: 'fixture/other' });
  assert.deepEqual(comparePrimaryValues(policy, rows), [
    'missing canonical value fixture:run',
    'noncanonical export fixture/other:run (use fixture)',
  ]);
});

test('built package matches, then reports drift without updating the baseline', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'public-api-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const pkg = join(cwd, 'packages/fixture');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  mkdirSync(join(cwd, 'docs'));
  writeFileSync(join(cwd, 'docs/application-api.json'), '{}');
  const write = (path, text) => writeFileSync(join(pkg, path), text);
  const target = {
    import: { types: './dist/index.d.ts', default: './dist/index.js' },
    require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
  };
  const manifest = (subpath, bin) =>
    write(
      'package.json',
      JSON.stringify({
        name: 'fixture',
        version: '2.0.0',
        type: 'module',
        exports: { '.': target, [subpath]: target },
        bin: { [bin]: 'dist/index.js' },
      })
    );
  manifest('./old', 'old-tool');
  const types = 'export interface Item {}\nexport declare const run: number;\n';
  write('dist/index.d.ts', types);
  write('dist/index.d.cts', types);
  write('dist/index.js', 'export const run = 1;');
  write('dist/index.cjs', 'exports.run = 1;');
  const baseline = csv(
    row('Item', 'type'),
    row('run', 'value'),
    row('old-tool', 'binary'),
    row('Item', 'type', '', 'fixture/old'),
    row('run', 'value', '', 'fixture/old')
  );
  const path = join(cwd, 'docs/public-api-inventory.csv');
  writeFileSync(path, baseline);
  const script = fileURLToPath(new URL('./inventory-public-api.mjs', import.meta.url));
  const check = () => spawnSync(process.execPath, [script, '--check'], { cwd, encoding: 'utf8' });

  const clean = check();
  assert.equal(clean.status, 0, clean.stderr);
  manifest('./new', 'new-tool');
  const changedTypes = 'export declare class Item {}\nexport type NewType = string;\n';
  write('dist/index.d.ts', changedTypes);
  write('dist/index.d.cts', changedTypes);
  write('dist/index.js', 'export class Item {}');
  write('dist/index.cjs', 'exports.Item = class {};');
  const drift = check();
  assert.equal(drift.status, 1);
  for (const line of [
    'changed fixture:Item (type -> value+type)',
    'added   fixture:NewType (type)',
    'removed fixture:run (value)',
    'removed fixture/old:Item (type)',
    'added   fixture/new:Item (value+type)',
    'removed fixture:bin:old-tool (binary)',
    'added   fixture:bin:new-tool (binary)',
  ])
    assert.ok(drift.stderr.includes(line), drift.stderr);

  write('dist/index.d.cts', types);
  const conditional = check();
  assert.equal(conditional.status, 1);
  assert.match(conditional.stderr, /CJS vs ESM declarations: fixture/);
  write('dist/index.d.cts', changedTypes);
  write('dist/index.cjs', 'exports.run = 1;');
  const cjs = check();
  assert.equal(cjs.status, 1);
  assert.match(cjs.stderr, /CJS vs ESM values: fixture/);
  target.browser = './dist/browser.js';
  manifest('./new', 'new-tool');
  const unsupported = check();
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stderr, /Unsupported exports map for fixture/);
  assert.equal(readFileSync(path, 'utf8'), baseline);
});
