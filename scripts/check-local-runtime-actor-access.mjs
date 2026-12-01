import path from 'node:path';
import ts from 'typescript';

export function readLocalRuntimeCheckOptions(repoRoot) {
  const configPath = path.join(repoRoot, 'tsconfig.json');
  const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
  if (error) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }
  return ts.parseJsonConfigFileContent(config, ts.sys, repoRoot).options;
}

export function findLocalRuntimeActorAccess(program, applicationFiles, runtimeFile) {
  const checker = program.getTypeChecker();
  const runtimeSource = program.getSourceFile(runtimeFile);
  if (!runtimeSource) throw new Error(`Could not resolve the local runtime source: ${runtimeFile}`);

  const declaredBy = (symbol, typeName, fileName = path.basename(runtimeFile)) =>
    symbol?.declarations?.some((declaration) => {
      const parent = declaration.parent;
      const owner = parent && (ts.isInterfaceDeclaration(parent) ? parent : parent.parent);
      return (
        declaration.getSourceFile().fileName === path.join(path.dirname(runtimeFile), fileName) &&
        owner &&
        (ts.isTypeAliasDeclaration(owner) || ts.isInterfaceDeclaration(owner)) &&
        owner.name.text === typeName
      );
    });

  function violationFor(type, name) {
    if (type.isUnion()) {
      for (const member of type.types) {
        const violation = violationFor(member, name);
        if (violation) return violation;
      }
      return undefined;
    }

    const member = checker.getPropertyOfType(type, name);
    if (name === 'getActor' || name === 'requireActor') {
      if (declaredBy(member, 'LocalRuntimeHost')) {
        return `Use runtime.actors instead of the deprecated ${name} lookup.`;
      }
      if (
        declaredBy(member, 'StartedNode', 'start-actor-web-node.ts') ||
        declaredBy(member, 'ServedNode', 'serve-actor-web-node.ts')
      ) {
        const method = name === 'getActor' ? 'get' : 'require';
        return `Use node.actors[key].${method}() instead of the deprecated ${name} lookup.`;
      }
    }

    if (name === 'actor' && declaredBy(member, 'LocalSourceFactories')) {
      return 'Use the runtime.actors handle directly instead of the deprecated .actor() alias.';
    }

    const actors = checker.getPropertyOfType(type, 'actors');
    if (!declaredBy(actors, 'LocalRuntimeHost')) return undefined;
    if (member && !declaredBy(member, 'LocalRuntimeHost')) {
      const actorMap = checker.getTypeOfSymbol(actors);
      if (checker.getPropertyOfType(actorMap, name)) {
        return `Use runtime.actors[${JSON.stringify(name)}] instead of the deprecated top-level alias.`;
      }
    }
    return undefined;
  }

  const violations = [];
  for (const file of applicationFiles) {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`Could not read application source: ${file}`);

    const check = (type, name) => {
      if (!name || !(ts.isIdentifier(name) || ts.isStringLiteralLike(name))) return;
      const message = violationFor(type, name.text);
      if (!message) return;
      const { line } = source.getLineAndCharacterOfPosition(name.getStart(source));
      violations.push({ file, line: line + 1, message });
    };

    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const name = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
        if (ts.isPropertyAccessExpression(node) || ts.isStringLiteralLike(name)) {
          check(checker.getTypeAtLocation(node.expression), name);
        }
      } else if (ts.isObjectBindingPattern(node)) {
        const type = checker.getTypeAtLocation(node);
        for (const element of node.elements) {
          if (!element.dotDotDotToken) {
            const name = element.propertyName ?? element.name;
            check(type, ts.isComputedPropertyName(name) ? name.expression : name);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return violations;
}

export function checkLocalRuntimeActorAccess(repoRoot, applicationFiles) {
  const runtimeFile = path.join(repoRoot, 'packages/actor-core-runtime/src/actor-web-client.ts');
  const program = ts.createProgram(
    [...applicationFiles, runtimeFile],
    readLocalRuntimeCheckOptions(repoRoot)
  );
  return findLocalRuntimeActorAccess(program, applicationFiles, runtimeFile);
}
