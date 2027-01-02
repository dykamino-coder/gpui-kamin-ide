import { inventoryFiles, inventoryReader, literal, sessionListeners, walk } from './capability-sources.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { apiMembers } from './capability-api.js'

export interface CapabilitySource { file: string; line: number; shared?: boolean }
export interface CapabilityItem {
  id: string; kind: string; name: string; sources: CapabilitySource[]
  routes?: string[]; handler?: string
}

/** Independent source inventory. Never derives support decisions from registration presence. */
export function capabilityInventory(base = fileURLToPath(new URL('../../', import.meta.url)), read = inventoryReader()) {
  const items = new Map<string, CapabilityItem>()
  const sources = new Map<string, ts.SourceFile>()
  const source = (file: string) => {
    if (!sources.has(file)) sources.set(file, read(file))
    return sources.get(file)!
  }
  const name = (node: ts.Node | undefined) => node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : undefined
  function add(kind: string, channel: string, file: string, node: ts.Node, shared?: boolean) {
    const id = `${kind}:${channel}`
    if (!items.has(id)) items.set(id, { id, kind, name: channel, sources: [] })
    const item = items.get(id)!
    item.sources.push({ file: path.relative(base, file).replaceAll('\\', '/'),
      line: source(file).getLineAndCharacterOfPosition(node.getStart()).line + 1, ...(shared === undefined ? {} : { shared }) })
    return item
  }
  const names = new Set<string>()
  for (const { file, member } of apiMembers(base, source)) {
    const memberName = name(member.name)
    if (!memberName) throw new Error('Unclassified API member shape')
    if (names.has(memberName)) throw new Error(`Duplicate API member ${memberName}`)
    names.add(memberName)
    add('api', memberName, file, member)
  }
  const methodRoutes = new Map<string, string[]>()
  function route(method: string, kind: string, channel: string, file: string, node: ts.Node) {
    if (!items.has(`api:${method}`)) add('api', method, file, node)
    const item = add(kind, channel, file, node)
    methodRoutes.set(method, [...(methodRoutes.get(method) ?? []), item.id])
  }
  const foundTables = new Set<string>()
  const tableChannels = new Map<string, string>()
  for (const tables of ['page-channels.ts', 'page-events.ts'].map(file => path.join(base, 'packages/contracts', file))) walk(source(tables), node => {
    if (!ts.isVariableDeclaration(node) || !['INVOKE', 'SEND', 'EVENT'].includes(name(node.name) ?? '')) return
    const kind = name(node.name)!.toLowerCase()
    foundTables.add(kind)
    let table = node.initializer
    while (table && (ts.isSatisfiesExpression(table) || ts.isAsExpression(table))) table = table.expression
    if (!table || !ts.isObjectLiteralExpression(table)) throw new Error('Unclassified channel table')
    for (const prop of table.properties) {
      if (!ts.isPropertyAssignment(prop) || !name(prop.name) || !literal(prop.initializer)) throw new Error('Unclassified channel table member')
      route(name(prop.name)!, kind, literal(prop.initializer)!, tables, prop)
      tableChannels.set(`${kind.toUpperCase()}.${name(prop.name)}`, literal(prop.initializer)!)
    }
  })
  if (foundTables.size !== 3) throw new Error('Missing channel tables')
  const shim = path.join(base, 'webview/src/bridge-shim.ts')
  const primitives: Record<string, string> = { inv: 'invoke', invShown: 'invoke', snd: 'send', sub: 'event' }
  walk(source(shim), node => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) && node.left.expression.getText() === 'bridge') {
      const method = node.left.name.text
      if (!items.has(`api:${method}`)) add('api', method, shim, node)
      walk(node.right, child => {
        if (!ts.isCallExpression(child) || !primitives[child.expression.getText()]) return
        const channel = literal(child.arguments[0]) ?? (method === 'invoke' ? '*' : undefined)
        if (!channel) throw new Error(`Unclassified dynamic shim channel in ${method}`)
        route(method, primitives[child.expression.getText()], channel, shim, child)
      })
    }
    if (ts.isCallExpression(node) && primitives[node.expression.getText()]) {
      const channel = literal(node.arguments[0])
      if (channel) add(primitives[node.expression.getText()], channel, shim, node)
    }
  })
  // Version prefetch serves a synchronous API from this existing invoke.
  methodRoutes.set('getVersion', ['invoke:get-version'])
  for (const [method, routes] of methodRoutes) {
    const item = items.get(`api:${method}`)
    if (!item) throw new Error(`Channel method missing from interface/shim: ${method}`)
    item.routes = [...new Set(routes)].sort()
  }
  const { shared, all } = inventoryFiles(base, source)
  function channel(file: string, node: ts.Node | undefined): string | undefined {
    const value = literal(node)
    // A page calls a declared channel by its table entry: INVOKE.getHomeSync.
    if (!value && node && ts.isPropertyAccessExpression(node)) return tableChannels.get(node.getText())
    if (value || !node || !ts.isIdentifier(node)) return value
    let result: string | undefined
    walk(source(file), declaration => {
      if (ts.isVariableDeclaration(declaration) && name(declaration.name) === node.text) result ??= literal(declaration.initializer)
    })
    return result
  }
  function outbound(kind: string, file: string, value: ts.Node | undefined, node: ts.Node) {
    const target = channel(file, value)
    if (target) add(kind, target, file, node, shared.has(file))
    else add('forward', `${path.relative(base, file).replaceAll('\\', '/')}#${value?.getText() ?? '?'}`, file, node, shared.has(file))
  }
  for (const file of all) {
    const relative = path.relative(base, file).replaceAll('\\', '/')
    const adapter = relative.startsWith('workspace/src/') || relative.startsWith('packages/host/')
    const tool = relative.includes('/mcp/tools/')
    walk(source(file), node => {
      if (ts.isSwitchStatement(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'channel') {
        for (const clause of node.caseBlock.clauses) {
          if (!ts.isCaseClause(clause)) continue
          const target = channel(file, clause.expression)
          if (!target) throw new Error(`Unclassified channel case: ${file}:${clause.expression.getText()}`)
          add('route', target, file, clause, shared.has(file))
        }
      }
      // Container adapters declare their dispatch sets outside ipcMain.
      if (adapter && ts.isVariableDeclaration(node) && /(?:^|_)(INVOKES|SENDS|EVENTS)$/.test(name(node.name) ?? '')) {
        const kind = name(node.name)!.match(/(?:^|_)(INVOKES|SENDS|EVENTS)$/)![1].slice(0, -1).toLowerCase()
        let count = 0
        if (node.initializer) walk(node.initializer, child => {
          if (ts.isArrayLiteralExpression(child)) for (const value of child.elements) {
            const target = literal(value)
            if (!target) throw new Error(`Unclassified adapter dispatch set: ${file}`)
            add(kind, target, file, value, false)
            count++
          }
        })
        if (!count) throw new Error(`Missing adapter dispatch set: ${file}`)
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
          [node.left, node.right].some(side => ts.isPropertyAccessExpression(side) && side.name.text === 'channel')) {
        const target = channel(file, ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'channel' ? node.right : node.left)
        if (target) {
          let context: ts.Node | undefined = node.parent
          while (context && !ts.isIfStatement(context)) context = context.parent
          const kind = context && ts.isIfStatement(context) ? context.expression.getText().match(/\.kind\s*===\s*['"](invoke|send|event)['"]/)?.[1] : undefined
          add(kind ?? 'route', target, file, node, shared.has(file))
        } else throw new Error(`Unclassified channel comparison: ${file}:${node.getText()}`)
      }
      if (ts.isCallExpression(node)) {
        const expression = node.expression.getText()
        if (ts.isPropertyAccessExpression(node.expression) &&
          ((node.expression.name.text === 'send' && /(?:\.webContents|\.sender)$/.test(node.expression.expression.getText())) ||
           ['broadcast', 'publish'].includes(node.expression.name.text)) ||
          expression === 'broadcast' ||
          // Console catch-up and visibility checks each address a single page.
          ['packages/host/console-tail.ts', 'packages/host/view-consoles.ts'].includes(relative) && expression === 'pageEventFrame' ||
          // The library composes a view's catch-up through local `send` and `event`.
          relative === 'packages/host/catch-up.ts' && ['send', 'event'].includes(expression)) {
          outbound('event', file, node.arguments[0], node)
        }
        // The host's one typed sender of page events: emitPageEvent(target, channel, ...args).
        if (expression === 'emitPageEvent') outbound('event', file, node.arguments[1], node)
        // A browser page's sends outside the page API: sendToWorkspaceHost(api, channel, ...args).
        if (expression === 'sendToWorkspaceHost') outbound('send', file, node.arguments[1], node)
        if (relative.startsWith('packages/client/composer/') && (expression === 'port.invoke' || expression === 'port.on'))
          outbound(expression === 'port.invoke' ? 'invoke' : 'event', file, node.arguments[0], node)
        if (expression in primitives && file !== shim) outbound(primitives[expression], file, node.arguments[0], node)
      }
      // Explicit wire frames include private workspace channels absent from the public API.
      if (ts.isObjectLiteralExpression(node)) {
        const prop = (key: string) => node.properties.find(p => 'name' in p && name(p.name) === key)
        const kind = prop('kind'), target = prop('channel')
        if (kind && ts.isPropertyAssignment(kind) && target) {
          const operation = literal(kind.initializer)
          if (['invoke', 'send', 'event'].includes(operation ?? '')) {
            outbound(operation!, file, ts.isPropertyAssignment(target) ? target.initializer : target.name, node)
          }
        }
      }
      if (tool) {
        if (ts.isFunctionDeclaration(node) && node.name && node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) &&
            (node.type?.getText() === 'Promise<McpResult>' || node.parameters.some(p => p.type?.getText() === 'Record<string, unknown>'))) {
          add('handler', node.name.text, file, node, shared.has(file))
        }
        if (ts.isVariableStatement(node) && node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
          for (const declaration of node.declarationList.declarations) {
            const fn = declaration.initializer
            if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
                (fn.type?.getText() === 'Promise<McpResult>' || declaration.type?.getText() === 'ToolHandler' ||
                 fn.parameters.some(p => p.type?.getText() === 'Record<string, unknown>'))) {
              const handler = name(declaration.name)
              if (!handler) throw new Error('Unclassified tool handler declaration')
              add('handler', handler, file, declaration, shared.has(file))
            }
          }
        }
      }
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.expression.getText() !== 'ipcMain') return
      const operation = node.expression.name.text
      if (!['handle', 'handleOnce', 'on', 'once'].includes(operation)) return
      if (relative === 'extension/src/sessions-bridge.ts' && operation === 'on' && ts.isIdentifier(node.arguments[0])) {
        const listeners = sessionListeners(node)
        if (!listeners.length) throw new Error('Unclassified dynamic IPC registration: SessionsBridge')
        for (const call of listeners) add('send', literal(call.arguments[0])!, file, call, shared.has(file))
        return
      }
      let registered = literal(node.arguments[0])
      if (!registered && ts.isIdentifier(node.arguments[0])) {
        const symbol = node.arguments[0].text
        walk(source(file), declaration => {
          if (ts.isVariableDeclaration(declaration) && name(declaration.name) === symbol) registered = literal(declaration.initializer)
        })
      }
      if (!registered) throw new Error(`Unclassified dynamic IPC registration: ${path.relative(base, file)}:${node.getText().slice(0, 90)}`)
      add(['handle', 'handleOnce'].includes(operation) ? 'invoke' : 'send', registered, file, node, shared.has(file))
    })
  }
  const registry = path.join(base, 'packages/host/main/mcp/tool-registry.ts')
  let foundRegistry = false
  walk(source(registry), node => {
    if (!ts.isVariableDeclaration(node) || name(node.name) !== 'toolRegistry') return
    foundRegistry = true
    if (!node.initializer || !ts.isNewExpression(node.initializer)) throw new Error('Unclassified tool registry shape')
    const array = node.initializer.arguments?.[0]
    if (!array || !ts.isArrayLiteralExpression(array)) throw new Error('Unclassified tool registry entries')
    for (const entry of array.elements) {
      if (!ts.isArrayLiteralExpression(entry)) throw new Error('Unclassified tool handler')
      // A handler may stand behind one check: inFolder(bashExecute).
      const value = entry.elements[1]
      const handler = name(value && ts.isCallExpression(value) && value.arguments.length === 1 ? value.arguments[0] : value)
      if (!literal(entry.elements[0]) || !handler) throw new Error('Unclassified tool handler')
      const item = add('tool', literal(entry.elements[0])!, registry, entry)
      if (item.handler) throw new Error(`Duplicate tool ${item.name}`)
      item.handler = handler
    }
  })
  if (!foundRegistry) throw new Error('Missing tool registry')
  return [...items.values()].sort((a, b) => a.id.localeCompare(b.id))
}
