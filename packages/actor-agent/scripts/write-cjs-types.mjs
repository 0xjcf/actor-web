import { readFile, writeFile } from 'node:fs/promises';

// CJS and ESM expose the same contracts. Type-only references resolve against
// ESM-only runtime declarations; local re-exports use the CJS declarations.
const modules = [
  'index',
  'agent-loop',
  'hosted-agent',
  'llm-provider',
  'loop',
  'runner',
  'terminal',
  'trace',
  'zod',
];
for (const name of modules) {
  let declaration = await readFile(new URL(`../dist/${name}.d.ts`, import.meta.url), 'utf8');
  if (name === 'zod') {
    // The declaration bundler emits plain imports for symbols used only as types.
    declaration = declaration.replace(
      /^import \{ (.+) \} from /gm,
      (_match, names) => `import type { ${names.replaceAll('type ', '')} } from `
    );
  }
  const cjsDeclaration = declaration
    .replace(
      /^import \{ ((?:type \w+(?:, )?)+) \} from /gm,
      (_match, names) => `import type { ${names.replaceAll('type ', '')} } from `
    )
    .replace(/^(import type .+);$/gm, "$1 with { 'resolution-mode': 'import' };")
    .replace(/from '\.\/([\w-]+)\.js'/g, (original, dependency) =>
      modules.includes(dependency) ? `from './${dependency}.cjs'` : original
    )
    .replace(/\/\/# sourceMappingURL=.*$/m, '');
  await writeFile(new URL(`../dist/${name}.d.cts`, import.meta.url), cjsDeclaration);
}
