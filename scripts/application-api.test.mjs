import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import applicationApi from '../docs/application-api.json' with { type: 'json' };

const topology = '@actor-web/runtime/topology';
const primary = new Set(
  Object.entries(applicationApi).flatMap(([entry, names]) =>
    names.map((name) => `${entry}:${name}`)
  )
);
// The published topology tutorial has a different spelling; don't allow it in checkout samples.
const npmRuntime = new Set([...primary].filter((key) => !key.startsWith('@actor-web/agent:')));
npmRuntime.delete(`${topology}:defineTopology`);
npmRuntime.add(`${topology}:defineActorWebTopology`);

// Inspect code, not prose or comments. Aliasing an import doesn't change its public name.
function valueImports(code) {
  const keys = [];
  const source = ts.createSourceFile('example.tsx', code, ts.ScriptTarget.Latest);
  function visit(node) {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier.text?.startsWith('@actor-web/')) {
      const entry = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (clause?.isTypeOnly) return;
      if (clause?.name) keys.push(`${entry}:default`);
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const spec of clause.namedBindings.elements) {
          if (!spec.isTypeOnly) keys.push(`${entry}:${(spec.propertyName ?? spec.name).text}`);
        }
      } else if (!clause?.name || clause.namedBindings) {
        keys.push(`${entry}:*`);
      }
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments[0]?.text?.startsWith('@actor-web/')
    ) {
      keys.push(`${node.arguments[0].text}:*`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return keys;
}

function checkExamples(path, sectionFilter = () => true) {
  const text = readFileSync(path, 'utf8');
  const found = new Set();
  let matchedSections = 0;
  for (const section of text.split(/(?=^## )/m)) {
    const heading = section.match(/^## (.+)$/m)?.[1] ?? '';
    if (!sectionFilter(heading)) continue;
    matchedSections++;
    const allowed = heading === 'From npm' ? npmRuntime : primary;
    for (const block of section.matchAll(
      /^```(?:[jt]sx?|typescript|javascript)\b[^\n]*\n([\s\S]*?)^```/gm
    )) {
      for (const key of valueImports(block[1])) {
        assert.ok(allowed.has(key), `${path} (${heading}): ${key} is not a primary import`);
        found.add(key);
      }
    }
  }
  assert.ok(matchedSections, `Missing introductory section: ${path}`);
  return found;
}

test('the API reference demonstrates every canonical value import', () => {
  assert.deepEqual(
    checkExamples('docs/site/api/index.md', (h) => h === 'Primary application imports'),
    primary
  );
});

test('checkout onboarding uses primary imports; npm examples keep the published spelling', () => {
  for (const file of readdirSync('docs/site/getting-started').filter((f) => f.endsWith('.md'))) {
    checkExamples(`docs/site/getting-started/${file}`);
  }
  checkExamples('docs/site/guides/hosted-agent.md');
  checkExamples('README.md', (h) => h === 'Working from the repository');
});

test('mixed and aliased imports use the exported value name, not the local name or a type', () => {
  const imports = valueImports(`
    import type { ActorRef } from '@actor-web/runtime';
    import { type ActorRequest, defineBehavior as behavior, node as n } from '@actor-web/runtime';
    import * as all from '@actor-web/agent';
    const runner = await import('@actor-web/agent/runner');
  `);
  assert.deepEqual(
    imports.filter((key) => !primary.has(key)),
    ['@actor-web/runtime:node', '@actor-web/agent:*', '@actor-web/agent/runner:*']
  );
  assert.equal(primary.has(`${topology}:defineActorWebTopology`), false);
  assert.equal(npmRuntime.has(`${topology}:defineTopology`), false);
});
