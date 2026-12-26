import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

/** A test editing one tree can reuse unchanged parses. Every scan still reads the
 * contents and resolves imports anew, including files added since the last scan. */
export function inventoryReader() {
  const parsed = new Map<string, ts.SourceFile>()
  return (file: string) => {
    const text = fs.readFileSync(file, 'utf8')
    const cached = parsed.get(file)
    if (cached?.text === text) return cached
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    parsed.set(file, tree)
    return tree
  }
}

export const walk = (node: ts.Node, visit: (node: ts.Node) => void) => { visit(node); node.forEachChild(child => walk(child, visit)) }
export const literal = (node: ts.Node | undefined): string | undefined => {
  if (!node) return undefined
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => '*' + span.literal.text).join('')
  return undefined
}

/** Resolve the private SessionsBridge.onIpc forwarding site at each call site.
 * A dynamic argument or changed wrapper must still fail the inventory. */
export function sessionListeners(call: ts.CallExpression): ts.CallExpression[] {
  const method = ts.findAncestor(call, ts.isMethodDeclaration)
  if (!method || !ts.isClassDeclaration(method.parent) ||
      method.parent.name?.text !== 'SessionsBridge' || method.name.getText() !== 'onIpc' ||
      !method.modifiers?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword) ||
      method.parameters[0]?.name.getText() !== call.arguments[0]?.getText()) return []
  const calls: ts.CallExpression[] = []
  walk(method.parent, node => {
    if (!ts.isPropertyAccessExpression(node) || node.expression.kind !== ts.SyntaxKind.ThisKeyword || node.name.text !== 'onIpc') return
    if (!ts.isCallExpression(node.parent) || node.parent.expression !== node || !literal(node.parent.arguments[0])) {
      throw new Error('Unclassified dynamic IPC registration: SessionsBridge.onIpc')
    }
    calls.push(node.parent)
  })
  return calls
}

export function inventoryFiles(base: string, source: (file: string) => ts.SourceFile) {
  function resolve(from: string, specifier: string) {
    const stem = specifier === '@kaminide/host-compat' ? path.join(base, 'packages/host/shim/host-compat')
      : specifier.startsWith('@kamin/bridge-client/') ? path.join(base, 'packages/client', specifier.slice('@kamin/bridge-client/'.length))
      : specifier.startsWith('@kamin/bridge-host/') ? path.join(base, 'packages/host', specifier.slice('@kamin/bridge-host/'.length))
      : specifier.startsWith('@kamin/bridge-contracts/') ? path.join(base, 'packages/contracts', specifier.slice('@kamin/bridge-contracts/'.length))
      : specifier.startsWith('.') ? path.resolve(path.dirname(from), specifier).replace(/\.(js|mjs)$/, '') : undefined
    return stem && [stem, `${stem}.ts`, `${stem}.tsx`, path.join(stem, 'index.ts')].find(file => fs.statSync(file, { throwIfNoEntry: false })?.isFile())
  }
  // The desktop entry can reach much of the shared graph. Preserve shared
  // membership first, then extend the visited set without traversing it twice.
  const all = new Set<string>()
  function visit(file: string) {
    if (all.has(file)) return
    all.add(file)
    walk(source(file), node => {
      let specifier: string | undefined
      if ((ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) || ts.isExportDeclaration(node)) specifier = literal(node.moduleSpecifier)
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) specifier = literal(node.arguments[0])
      if (specifier) {
        const next = resolve(file, specifier)
        if (next) visit(next)
      }
    })
  }
  visit(path.join(base, 'packages/host/bridge-host.ts'))
  const shared = new Set(all)
  visit(path.join(base, 'extension/src/index.ts'))
  function includeSources(directory: string) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) includeSources(file)
      else if (/\.tsx?$/.test(file) && !/\.(test|spec)\./.test(file)) all.add(file)
    }
  }
  for (const dir of ['extension/src', 'workspace/src', 'packages/host', 'webview/src', 'packages/browser-client/src']) {
    includeSources(path.join(base, dir))
  }
  return { shared, all }
}
