// Module references of one source file, read from the TypeScript syntax tree.
//
// Every construct that names another module is reported: static imports,
// `import x = require()`, re-exports, dynamic `import()`, `require()`, mock
// registrations of the test runners, `import("x")` types, relative
// `declare module` augmentations and `/// <reference path>` directives.
// `typeOnly` says whether the reference survives compilation: a reference that
// the compiler erases cannot load the other module at run time.
import ts from "typescript";

const K = ts.SyntaxKind;
const MOCK_OWNERS = new Set(["vi", "vitest", "jest"]);
const MOCK_CALLS = new Set(["mock", "doMock", "unmock", "doUnmock", "importActual",
  "importMock", "requireActual", "requireMock"]);

function scriptKind(fileName) {
  if (/\.tsx$/i.test(fileName)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(fileName)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/i.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

const literal = (node) =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;

const typeClause = (clause) =>
  Boolean(clause.isTypeOnly) || clause.phaseModifier === K.TypeKeyword;

// The value bindings an import statement introduces (bindings not marked `type`).
function valueBindings(clause) {
  const names = [];
  if (clause.name) names.push(clause.name.text);
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamespaceImport(bindings)) names.push(bindings.name.text);
  if (bindings && ts.isNamedImports(bindings)) {
    for (const element of bindings.elements) if (!element.isTypeOnly) names.push(element.name.text);
  }
  return names;
}

// Whether an identifier is read as a value. The compiler drops an import whose
// bindings are only ever named in type positions (unless verbatimModuleSyntax).
// Unknown shapes count as value uses: the answer errs towards "runtime".
function valueUse(node) {
  const parent = node.parent;
  if (ts.isExportSpecifier(parent)) {
    return !parent.isTypeOnly && !parent.parent.parent.isTypeOnly
      && (parent.propertyName ?? parent.name) === node;
  }
  if (parent.name === node && !ts.isShorthandPropertyAssignment(parent)) return false;
  if (parent.propertyName === node) return false;
  for (let at = node; at.parent; at = at.parent) {
    const above = at.parent;
    if (ts.isImportDeclaration(above) || ts.isImportEqualsDeclaration(above)) return false;
    if (ts.isExpressionWithTypeArguments(above)) {
      const clause = above.parent;
      return above.expression === at && ts.isHeritageClause(clause)
        && clause.token === K.ExtendsKeyword && ts.isClassLike(clause.parent);
    }
    if (ts.isTypeNode(above) || ts.isTypeAliasDeclaration(above) || ts.isInterfaceDeclaration(above)) {
      return false;
    }
  }
  return true;
}

function valueNames(sourceFile) {
  const used = new Set();
  const visit = (node) => {
    if (ts.isIdentifier(node) && valueUse(node)) used.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return used;
}

/**
 * @param {string} fileName decides the dialect (TS, TSX, JS, JSX)
 * @param {string} text file contents
 * @param {{verbatim?: boolean}} [options] verbatimModuleSyntax of the governing tsconfig
 * @returns {{references: {specifier: string, typeOnly: boolean, form: string}[], opaque: number}}
 *   `opaque` counts dynamic imports whose argument is not a string literal.
 */
export function moduleReferences(fileName, text, { verbatim = false } = {}) {
  const kind = scriptKind(fileName);
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  // JavaScript has no erasable imports; every one of them is executed.
  const keepAll = verbatim || kind === ts.ScriptKind.JS || kind === ts.ScriptKind.JSX;
  const references = [];
  let opaque = 0;
  let used = null;
  const erased = (names) => {
    if (keepAll) return false;
    used ??= valueNames(sourceFile);
    return !names.some((name) => used.has(name));
  };
  const add = (specifier, typeOnly, form) => {
    if (specifier !== null) references.push({ specifier, typeOnly, form });
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const names = clause ? valueBindings(clause) : [];
      const bindsNothing = clause !== undefined && names.length === 0;
      const typeOnly = clause !== undefined
        && (typeClause(clause) || (keepAll ? false : bindsNothing ? hasBindings(clause) : erased(names)));
      add(literal(node.moduleSpecifier), typeOnly, "import");
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(literal(node.moduleReference.expression),
        node.isTypeOnly || erased([node.name.text]), "import-require");
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const named = node.exportClause && ts.isNamedExports(node.exportClause)
        ? node.exportClause.elements : null;
      const allTypes = named !== null && named.length > 0 && named.every((e) => e.isTypeOnly);
      add(literal(node.moduleSpecifier), node.isTypeOnly || (!keepAll && allTypes), "re-export");
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const first = node.arguments[0];
      if (callee.kind === K.ImportKeyword) {
        const prefix = literal(first) === null ? staticHead(first) : null;
        const href = first && ts.isPropertyAccessExpression(first) ? first.expression : first;
        if (literal(first) === null && prefix === null && !fileUrl(href)) opaque += 1;
        add(literal(first) ?? prefix, false, "dynamic-import");
      } else if (ts.isIdentifier(callee) && callee.text === "require") {
        add(literal(first), false, "require");
      } else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        const owner = callee.expression.text;
        const method = callee.name.text;
        if (owner === "require" && method === "resolve") add(literal(first), false, "require");
        if (MOCK_OWNERS.has(owner) && MOCK_CALLS.has(method)) add(literal(first), false, "mock");
      }
    } else if (fileUrl(node)) {
      const first = node.arguments[0];
      add(literal(first) === null ? staticHead(first) : `\0path:${literal(first)}`, false, "file-url");
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      add(ts.isLiteralTypeNode(argument) ? literal(argument.literal) : null, true, "import-type");
    } else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)
        && /^\.{1,2}\//.test(node.name.text)) {
      add(node.name.text, true, "module-augmentation");
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  for (const reference of sourceFile.referencedFiles) {
    add(`\0path:${reference.fileName}`, true, "reference-path");
  }
  return { references, opaque };
}

// `new URL("../x.ts", import.meta.url)` names a file next to the module. Tests
// load another package through it so that the type check does not follow.
function fileUrl(node) {
  if (!node || !ts.isNewExpression(node) || !ts.isIdentifier(node.expression)
      || node.expression.text !== "URL" || node.arguments?.length !== 2) return false;
  const origin = node.arguments[1];
  return ts.isPropertyAccessExpression(origin) && origin.name.text === "url"
    && ts.isMetaProperty(origin.expression);
}

// A template such as `../../webview/${file}` fixes the directory it reads from.
function staticHead(node) {
  if (!node || !ts.isTemplateExpression(node) || !/^\.{1,2}\//.test(node.head.text)) return null;
  return `\0glob:${node.head.text}`;
}

// `import { type A } from "x"` and `import {} from "x"` bind no value; only the
// first one names something, and only it is erased.
function hasBindings(clause) {
  const bindings = clause.namedBindings;
  return Boolean(bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0);
}
