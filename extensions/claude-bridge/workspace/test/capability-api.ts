import path from 'node:path'
import ts from 'typescript'

/** Follow the shared API's local interface composition, failing closed on unknown inheritance. */
export function apiMembers(base: string, source: (file: string) => ts.SourceFile) {
  const members: { file: string; member: ts.TypeElement }[] = []
  const visiting = new Set<string>()
  function visit(file: string, name: string) {
    const key = `${file}#${name}`
    if (visiting.has(key)) throw new Error(`Unclassified inherited API members: cycle ${key}`)
    visiting.add(key)
    const ast = source(file)
    const api = ast.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === name)
    if (!api || !ts.isInterfaceDeclaration(api)) throw new Error(`Missing ${name} in ${file}`)
    for (const clause of api.heritageClauses ?? []) for (const parent of clause.types) {
      if (!ts.isIdentifier(parent.expression) || parent.typeArguments?.length) {
        throw new Error(`Unclassified inherited API members in ${file}`)
      }
      const symbol = parent.expression.text
      const local = ast.statements.some(node => ts.isInterfaceDeclaration(node) && node.name.text === symbol)
      if (local) { visit(file, symbol); continue }
      let found = false
      for (const node of ast.statements) {
        if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) ||
            !node.moduleSpecifier.text.startsWith('.')) continue
        const bindings = node.importClause?.namedBindings
        if (!bindings || !ts.isNamedImports(bindings)) continue
        const imported = bindings.elements.find(item => item.name.text === symbol)
        if (!imported) continue
        const target = path.resolve(path.dirname(file), node.moduleSpecifier.text.replace(/\.js$/, '.ts'))
        visit(target, imported.propertyName?.text ?? imported.name.text)
        found = true
      }
      if (!found) throw new Error(`Unclassified inherited API members in ${file}: ${symbol}`)
    }
    for (const member of api.members) members.push({ file, member })
    visiting.delete(key)
  }
  visit(path.join(base, 'packages/contracts/types.ts'), 'KaminBridgeApi')
  return members
}
