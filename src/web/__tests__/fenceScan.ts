import ts from 'typescript';

/**
 * AST scanners used by importFence.spec.ts (test-only code, never bundled).
 * They parse with the TypeScript compiler so comments, strings and type-only
 * syntax are never mistaken for runtime code.
 */

export const NON_LITERAL = '<non-literal specifier>';

/** Node-only globals: referencing one in browser code is a ReferenceError in Chrome. */
export const NODE_GLOBALS: ReadonlySet<string> = new Set([
  'Buffer',
  'process',
  '__dirname',
  '__filename',
  'global',
  'setImmediate',
  'clearImmediate',
  'require'
]);

function parse(fileName: string, source: string): ts.SourceFile {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true, kind);
}

const literal = (node: ts.Node | undefined): string =>
  node && ts.isStringLiteralLike(node) ? node.text : NON_LITERAL;

/** Specifier of a runtime import-like node, or undefined (type-only forms are erased at build time). */
function importSpecifier(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node)) {
    return node.importClause?.isTypeOnly ? undefined : literal(node.moduleSpecifier);
  }
  if (ts.isExportDeclaration(node)) {
    return !node.isTypeOnly && node.moduleSpecifier ? literal(node.moduleSpecifier) : undefined;
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.isTypeOnly ? undefined : literal(node.moduleReference.expression);
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
    const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
    return isDynamicImport || isRequire ? literal(node.arguments[0]) : undefined;
  }
  return undefined;
}

/** Module specifiers that survive compilation (everything except `import type` / `export type`). */
export function runtimeImports(fileName: string, source: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const spec = importSpecifier(node);
    if (spec !== undefined) found.push(spec);
    ts.forEachChild(node, visit);
  };
  visit(parse(fileName, source));
  return found;
}

/** True when `id` is read as a value (not a property name, declaration name or type). */
function isValueReference(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (ts.isTypeOfExpression(parent)) return false; // `typeof process` guards are browser-safe
  if (ts.isShorthandPropertyAssignment(parent)) return true; // `{ process }` reads the value
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === id; // `x.process` is fine
  if (ts.isQualifiedName(parent)) return false; // NodeJS.Timeout
  if (ts.isBindingElement(parent) && parent.propertyName === id) return false; // `{ process: p } = x`
  return (parent as ts.Node & { name?: ts.Node }).name !== id; // declarations, property names, specifiers
}

/** Value-position references to NODE_GLOBALS, as 'name (line N)'. */
export function nodeGlobalUses(fileName: string, source: string): string[] {
  const sf = parse(fileName, source);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && NODE_GLOBALS.has(node.text) && isValueReference(node)) {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      found.push(`${node.text} (line ${line + 1})`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}
