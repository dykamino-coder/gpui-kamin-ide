import ts from 'typescript'
import { canonical, hash, type Capture, type Definition, type Field } from './model.js'

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}
function key(node: ts.Node | undefined): string | undefined {
  return node && (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node))
    ? node.text
    : undefined
}
type Fn = ts.FunctionDeclaration | ts.MethodDeclaration | ts.ArrowFunction | ts.FunctionExpression
const isFn = (n: ts.Node): n is Fn =>
  ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)

/** Backward slice from append sinks. Registry entries are explicitly reader evidence. */
export function extractClaude(binary: Buffer, version: string, fingerprint: string): Capture {
  const anchor = binary.indexOf('{user:"transcript",assistant:', Math.floor(binary.length / 2))
  if (anchor < 0) throw new Error('Claude transcript registry anchor missing')
  const start = binary.lastIndexOf(0, anchor) + 1,
    end = binary.indexOf(0, anchor)
  if (end < start) throw new Error('Claude embedded source boundary missing')
  const text = binary.subarray(start, end).toString('utf8')
  if (!text.includes(`Version: ${version}`)) throw new Error('Claude embedded source/runtime version mismatch')
  return analyzeClaude(text, version, fingerprint)
}

export function analyzeClaude(text: string, version: string, fingerprint: string): Capture {
  const ast = ts.createSourceFile('embedded.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const functions = new Map<string, Fn[]>(),
    calls = new Map<string, ts.CallExpression[]>()
  const bindings = new Map<string, ts.Expression[]>(),
    boundaries = new Set<string>()
  const definitions: Record<string, Definition> = {}
  const callName = (expression: ts.Expression) =>
    ts.isPropertyAccessExpression(expression) ? expression.name.text : key(expression)
  walk(ast, (node) => {
    if (isFn(node)) {
      const name = key(node.name) ?? (ts.isVariableDeclaration(node.parent) ? key(node.parent.name) : undefined)
      if (name) functions.set(name, [...(functions.get(name) ?? []), node])
    }
    if (ts.isCallExpression(node)) {
      const name = callName(node.expression)
      if (name) calls.set(name, [...(calls.get(name) ?? []), node])
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const name = key(node.name)
      if (name) bindings.set(name, [...(bindings.get(name) ?? []), node.initializer])
    }
  })
  const signature = (node: ts.Node) => hash(node.getText(ast))
  const note = (where: string, node: ts.Node, reason: string) =>
    boundaries.add(`${where}@${node.pos}: ${reason} [sha256:${signature(node)}]`)
  const objects = new Map<ts.Node, string>()
  const counts = new Map<string, number>()
  const locals = new Map<Fn, Map<string, ts.Expression[]>>()
  const enclosingFunction = (node: ts.Node): Fn | undefined => {
    for (let parent = node.parent; parent; parent = parent.parent) if (isFn(parent)) return parent
    return undefined
  }
  let budget = 30000
  function resolve(expression: ts.Expression, owner: string, depth: number, seen: Set<ts.Node>): string[] {
    if (--budget <= 0 || depth > 16) {
      note(owner, expression, 'backward analysis budget/depth boundary')
      return []
    }
    if (seen.has(expression)) return []
    const next = new Set(seen).add(expression)
    if (ts.isParenthesizedExpression(expression) || ts.isAwaitExpression(expression) || ts.isAsExpression(expression))
      return resolve(expression.expression, owner, depth + 1, next)
    if (ts.isConditionalExpression(expression))
      return [
        ...resolve(expression.whenTrue, owner, depth + 1, next),
        ...resolve(expression.whenFalse, owner, depth + 1, next),
      ]
    if (ts.isBinaryExpression(expression))
      return [...resolve(expression.left, owner, depth + 1, next), ...resolve(expression.right, owner, depth + 1, next)]
    if (ts.isArrayLiteralExpression(expression))
      return expression.elements.flatMap((e) =>
        resolve(ts.isSpreadElement(e) ? e.expression : e, owner, depth + 1, next),
      )
    if (ts.isObjectLiteralExpression(expression)) {
      const existing = objects.get(expression)
      if (existing) return [existing]
      const tag = expression.properties.find((p) => ts.isPropertyAssignment(p) && key(p.name) === 'type')
      const type =
        tag && ts.isPropertyAssignment(tag) && ts.isStringLiteral(tag.initializer) ? tag.initializer.text : undefined
      const base = `writer::${type ?? 'object'}::${owner}`,
        ordinal = counts.get(base) ?? 0
      counts.set(base, ordinal + 1)
      const id = `${base}#${ordinal}`
      objects.set(expression, id)
      const fields: Record<string, Field> = {}
      definitions[id] = {
        id,
        kind: type ? 'record' : 'object',
        fields,
        signature: signature(expression),
        source: 'embedded-transcript-module',
        evidence: 'code',
      }
      for (const [index, property] of expression.properties.entries()) {
        if (ts.isSpreadAssignment(property)) {
          fields[`...${index}`] = {
            signature: signature(property),
            refs: resolve(property.expression, `${id}.spread${index}`, depth + 1, next),
          }
          note(id, property, 'spread may contain runtime fields; resolved object alternatives retained')
        } else {
          const name = key(property.name)
          if (!name) {
            note(id, property, 'computed property')
            continue
          }
          const value = ts.isPropertyAssignment(property)
            ? property.initializer
            : ts.isShorthandPropertyAssignment(property)
              ? property.name
              : undefined
          fields[name] = {
            signature: signature(property),
            refs: value ? resolve(value, `${id}.${name}`, depth + 1, next) : [],
          }
        }
      }
      return [id]
    }
    if (ts.isIdentifier(expression)) {
      // A for-of binding denotes an element of its iterable, not a module variable.
      for (let parent: ts.Node | undefined = expression.parent; parent; parent = parent.parent) {
        if (
          ts.isForOfStatement(parent) &&
          ts.isVariableDeclarationList(parent.initializer) &&
          parent.initializer.declarations.some((d) => key(d.name) === expression.text)
        ) {
          return resolve(parent.expression, owner, depth + 1, next)
        }
        if (isFn(parent)) break
      }
      // Resolve a parameter in its lexical function before consulting local declarations.
      for (let parent: ts.Node | undefined = expression.parent; parent; parent = parent.parent) {
        if (!isFn(parent)) continue
        const index = parent.parameters.findIndex((p) => key(p.name) === expression.text)
        if (index >= 0) {
          const name =
            key(parent.name) ?? (ts.isVariableDeclaration(parent.parent) ? key(parent.parent.name) : undefined)
          const sites = name ? (calls.get(name) ?? []) : []
          if (!sites.length) note(owner, expression, 'runtime parameter / caller outside embedded module')
          return sites.flatMap((site) =>
            site.arguments[index] ? resolve(site.arguments[index]!, owner, depth + 1, next) : [],
          )
        }
        if (!locals.has(parent)) {
          const scope = new Map<string, ts.Expression[]>()
          const scan = (n: ts.Node): void => {
            if (n !== parent && isFn(n)) return
            if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer)
              scope.set(n.name.text, [...(scope.get(n.name.text) ?? []), n.initializer])
            ts.forEachChild(n, scan)
          }
          scan(parent.body ?? parent)
          locals.set(parent, scope)
        }
        const local = locals.get(parent)!.get(expression.text) ?? []
        if (local.length) {
          const alternatives = [...local]
          // Array builders are populated after `let entries=[]`. Keep every branch.
          walk(parent.body ?? parent, (node) => {
            if (
              ts.isCallExpression(node) &&
              ts.isPropertyAccessExpression(node.expression) &&
              node.expression.name.text === 'push' &&
              key(node.expression.expression) === expression.text &&
              enclosingFunction(node) === parent
            )
              alternatives.push(...node.arguments)
            if (
              ts.isBinaryExpression(node) &&
              node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
              key(node.left) === expression.text &&
              enclosingFunction(node) === parent
            )
              alternatives.push(node.right)
          })
          return alternatives.flatMap((e) => resolve(e, owner, depth + 1, next))
        }
      }
      const values = bindings.get(expression.text) ?? []
      if (values.length === 1) return resolve(values[0]!, owner, depth + 1, next)
      note(owner, expression, values.length ? 'ambiguous lexical binding' : 'external/runtime identifier')
      return []
    }
    if (ts.isCallExpression(expression)) {
      if (
        ts.isPropertyAccessExpression(expression.expression) &&
        ['filter', 'slice', 'concat'].includes(expression.expression.name.text)
      ) {
        return [
          ...resolve(expression.expression.expression, owner, depth + 1, next),
          ...(expression.expression.name.text === 'concat'
            ? expression.arguments.flatMap((arg) => resolve(arg, owner, depth + 1, next))
            : []),
        ]
      }
      const name = callName(expression.expression),
        candidates = name ? (functions.get(name) ?? []) : []
      if (candidates.length !== 1) {
        note(owner, expression, 'external or ambiguous call')
        return []
      }
      const returned: ts.Expression[] = []
      const body = candidates[0]!.body
      const scan = (n: ts.Node): void => {
        if (isFn(n) && n !== candidates[0]) return
        if (ts.isReturnStatement(n) && n.expression) returned.push(n.expression)
        ts.forEachChild(n, scan)
      }
      if (body && ts.isBlock(body)) scan(body)
      else if (body) returned.push(body)
      if (!returned.length) note(owner, expression, 'call without statically resolved return')
      return returned.flatMap((e) => resolve(e, owner, depth + 1, next))
    }
    if (ts.isPropertyAccessExpression(expression)) {
      const alternatives = resolve(expression.expression, owner, depth + 1, next)
      const refs = alternatives.flatMap((id) => definitions[id]?.fields[expression.name.text]?.refs ?? [])
      if (refs.length) return refs
      note(owner, expression, 'runtime member value / unresolved object field')
    } else if (ts.isElementAccessExpression(expression)) note(owner, expression, 'runtime indexed member value')
    return []
  }
  // Discover functions containing a native append and a serialization call of a parameter.
  const sinks: { name: string; parameter: number; serializer: string }[] = []
  for (const [name, candidates] of functions)
    for (const fn of candidates) {
      const body = fn.body?.getText(ast) ?? ''
      if (!/appendFile(?:Sync)?\s*\(|O_APPEND/.test(body) || !/transcript|appendEntryToExistingFile/.test(body))
        continue
      walk(fn, (node) => {
        if (!ts.isCallExpression(node) || node.arguments.length !== 1) return
        const arg = node.arguments[0]!
        const parameter = fn.parameters.findIndex((p) => key(p.name) === key(arg))
        if (parameter < 0 || (callName(node.expression) !== 'stringify' && !/\\n|\n/.test(node.parent.getText(ast))))
          return
        const serializer = callName(node.expression) ?? 'unknown'
        sinks.push({ name, parameter, serializer })
        if (serializer !== 'stringify') note(name, node, 'serialization alias imported from another embedded module')
      })
    }
  if (!sinks.length) throw new Error('Claude native serialization/append sinks missing')
  for (const sink of sinks)
    for (const site of calls.get(sink.name) ?? []) {
      const arg = site.arguments[sink.parameter]
      if (arg) resolve(arg, sink.name, 0, new Set())
    }
  // Resume policy registry is a separate source, never claimed as writer field evidence.
  walk(ast, (node) => {
    if (!ts.isObjectLiteralExpression(node)) return
    const properties = node.properties.filter(ts.isPropertyAssignment)
    if (
      !properties.some(
        (p) =>
          key(p.name) === 'user' &&
          ts.isStringLiteral(p.initializer) &&
          ['transcript', 'message'].includes(p.initializer.text),
      )
    )
      return
    for (const property of properties) {
      const name = key(property.name)
      if (!name) continue
      const id = `reader::${name}`
      definitions[id] = {
        id,
        kind: 'resume-policy',
        fields: {},
        signature: signature(property),
        source: 'embedded-resume-module',
        evidence: 'code',
      }
    }
  })
  // Keep resume member reads separate from backwards writer evidence.
  for (const [name, candidates] of functions)
    for (const fn of candidates) {
      const body = fn.body?.getText(ast) ?? ''
      if (!/JSON\.parse\(/.test(body)) continue
      const fields: Record<string, Field> = {}
      walk(fn.body!, (node) => {
        if (!ts.isPropertyAccessExpression(node)) return
        const parts: string[] = []
        let root: ts.Expression = node
        while (ts.isPropertyAccessExpression(root)) {
          parts.unshift(root.name.text)
          root = root.expression
        }
        if (ts.isIdentifier(root) && parts.length)
          fields[`${root.text}.${parts.join('.')}`] = {
            signature: 'observed source read path; record alias not proven',
            refs: [],
          }
      })
      const id = `reader-paths::${name}`
      definitions[id] = {
        id,
        kind: 'resume-read-candidate',
        fields,
        signature: signature(fn),
        source: 'embedded-resume-module',
        evidence: 'code',
      }
      note(
        id,
        fn,
        'JSON.parse containing function: member paths retained as read candidates; aliases and imported resume readers are unresolved',
      )
    }
  const writerSchema = extractClaudeWriterSchema(ast)
  boundaries.add(
    'Analysis covers the embedded transcript module only; imported callers (including message object builders), serialization aliases, computed properties and runtime fields remain explicit boundaries. Candidate sinks require serialization in an append function; imported alias-to-append dataflow is not proven.',
  )
  for (const d of Object.values(definitions)) for (const f of Object.values(d.fields)) f.evidence = 'code'
  return {
    version,
    fingerprint,
    definitions,
    roots: Object.keys(definitions).sort(),
    sources: [
      { id: 'embedded-transcript-module', sha256: hash(text), role: 'writer' },
      { id: 'embedded-resume-module', sha256: hash(text), role: 'reader' },
    ],
    boundaries: [...boundaries].sort(),
    metadata: {
      completeness: 'partial',
      sinks,
      ...(writerSchema ? { writerSchema } : {}),
      analysis:
        'backward slice from parameter serialization in append functions; reader registry separately identified',
      schemaHash: hash(canonical(definitions)),
    },
  }
}

/** Extract Claude native transcript envelope, message and usage shapes from the
 *  embedded JS AST so writer audits read pinned client shapes from the snapshot. */
function extractClaudeWriterSchema(ast: ts.SourceFile): {
  requiredTop: string[]
  userMessageKeys: string[]
  assistantMessageRequired: string[]
  usageNumericKeys: string[]
} | null {
  const envelopeKeys = new Set<string>()
  const assistantMessageSets: Set<string>[] = []
  const userMessageKeys = new Set<string>()
  const usageNumericKeys = new Set<string>()

  const literalKeys = (obj: ts.ObjectLiteralExpression): Map<string, ts.Expression | undefined> => {
    const map = new Map<string, ts.Expression | undefined>()
    for (const p of obj.properties) {
      if (ts.isPropertyAssignment(p)) {
        const k = key(p.name)
        if (k) map.set(k, p.initializer)
      } else if (ts.isShorthandPropertyAssignment(p)) {
        map.set(p.name.text, p.name)
      }
    }
    return map
  }

  walk(ast, (node) => {
    if (!ts.isObjectLiteralExpression(node)) return
    const props = literalKeys(node)
    // Transcript envelope metadata builder: `{ userType, entrypoint, cwd, sessionId, version, ... }`.
    if (props.has('userType') && props.has('cwd') && props.has('sessionId')) {
      for (const k of ['userType', 'cwd', 'sessionId']) envelopeKeys.add(k)
    }
    // Transcript entry record with `parentUuid`, `isSidechain`, `sessionId`, `timestamp`.
    if (props.has('parentUuid') && props.has('isSidechain') && props.has('sessionId')) {
      for (const k of ['parentUuid', 'isSidechain', 'sessionId']) envelopeKeys.add(k)
    }
    // Synthetic assistant transcript entry: `{ type: "assistant", uuid, timestamp, message: { ... } }`.
    const typeInit = props.get('type')
    if (
      typeInit &&
      ts.isStringLiteral(typeInit) &&
      typeInit.text === 'assistant' &&
      props.has('uuid') &&
      props.has('timestamp') &&
      props.has('message')
    ) {
      for (const k of ['type', 'uuid', 'timestamp', 'message']) envelopeKeys.add(k)
    }
    // Assistant message literal: `{ id, type: "message", role: "assistant", model, content, stop_reason, stop_sequence, usage }`.
    const roleInit = props.get('role')
    if (
      typeInit &&
      ts.isStringLiteral(typeInit) &&
      typeInit.text === 'message' &&
      roleInit &&
      ts.isStringLiteral(roleInit) &&
      roleInit.text === 'assistant' &&
      props.has('stop_reason') &&
      props.has('stop_sequence') &&
      props.has('usage')
    ) {
      assistantMessageSets.push(new Set(props.keys()))
    }
    // User message literal: `{ role: "user", content }`.
    if (
      roleInit &&
      ts.isStringLiteral(roleInit) &&
      roleInit.text === 'user' &&
      props.has('content') &&
      props.size === 2
    ) {
      userMessageKeys.add('role')
      userMessageKeys.add('content')
    }
    // Token usage object literal with all 4 core numeric counters.
    if (
      props.has('input_tokens') &&
      props.has('output_tokens') &&
      props.has('cache_creation_input_tokens') &&
      props.has('cache_read_input_tokens')
    ) {
      for (const [k, init] of props) {
        if (init && ts.isNumericLiteral(init)) usageNumericKeys.add(k)
      }
    }
  })

  if (!envelopeKeys.size || !assistantMessageSets.length || !userMessageKeys.size || !usageNumericKeys.size) {
    return null
  }
  const commonAssistant = [...assistantMessageSets[0]!].filter((k) =>
    assistantMessageSets.every((set) => set.has(k)),
  )
  return {
    requiredTop: [...envelopeKeys].sort(),
    userMessageKeys: [...userMessageKeys].sort(),
    assistantMessageRequired: commonAssistant.sort(),
    usageNumericKeys: [...usageNumericKeys].sort(),
  }
}
