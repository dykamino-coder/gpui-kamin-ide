import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { periodic, periodicCounts, periodicIntervals } from './periodic-timers'

const SRC = path.resolve(__dirname, '../..')

/** One interval per process, never one per session, socket, stream or watcher.
 *  A per-session timer goes through periodic(), which shares one interval per
 *  kind and shows in the runtime diagnostics. */
const PROCESS_WIDE: Record<string, string> = {
  'core/utils/registered-timers.ts': 'the attributed native timer factory',
  'core/utils/periodic-timers.ts': 'the shared interval of each kind',
  'core/dashboard/background-jobs.ts': 'account, health and usage refresh for the whole server',
  'core/dashboard/system-stats.ts': 'one machine sampler',
  'core/pty/console-shrink.ts': 'one opt-in sweep for all sessions',
  'core/pty/history-lock.ts': 'lives only while one history rewrite holds the lock',
  'core/pty/session-hibernation.ts': 'one idle sweep for all sessions',
  'core/pty/session-reaper.ts': 'one reaper for all sessions',
  'core/server/dashboard-feed.ts': 'one tick per feed, shared by its subscribers',
  'core/stats/database/maintenance.ts': 'one database maintenance tick',
  'core/stats/database/write-lock.ts': 'one writer queue watch',
  'core/stats/jsonl-sweeper.ts': 'one statistics sweep',
}

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      // The dashboard page runs in the browser, not in the server process.
      if (entry.name !== 'node_modules' && file !== path.join(SRC, 'ui')) sources(file, found)
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.(test|bench|e2e|test-support)\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith('test-clock.ts')
    )
      found.push(file)
  }
  return found
}

/** Resolve bindings rather than trusting the presence of an unrelated import. */
function timerViolations(files: readonly string[], fixtures: Record<string, string> = {}): string[] {
  const options = { noLib: true, noResolve: true }
  const host = ts.createCompilerHost(options)
  const read = host.getSourceFile.bind(host)
  const fixtureSources = new Map(Object.entries(fixtures).map(([file, source]) => [path.normalize(file), source]))
  host.getSourceFile = (file, language, error, fresh) =>
    fixtureSources.has(path.normalize(file))
      ? ts.createSourceFile(file, fixtureSources.get(path.normalize(file))!, language, true)
      : read(file, language, error, fresh)
  const program = ts.createProgram([...files], options, host)
  const checker = program.getTypeChecker()
  const violations: string[] = []
  const declaration = (node: ts.Node) => checker.getSymbolAtLocation(node)?.declarations?.[0]
  const importedFactory = (node: ts.Expression): boolean => {
    if (!ts.isIdentifier(node)) return false
    const decl = declaration(node)
    if (!decl || !ts.isImportSpecifier(decl) || (decl.propertyName ?? decl.name).text !== 'registeredTimers')
      return false
    const statement = decl.parent.parent.parent
    return (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text.endsWith('/registered-timers')
    )
  }
  const factory = (node?: ts.Expression): boolean =>
    !!node && ts.isCallExpression(node) && importedFactory(node.expression)
  const binding = (node: ts.Expression): boolean => {
    if (!ts.isIdentifier(node)) return false
    const decl = declaration(node)
    return !!decl && ts.isVariableDeclaration(decl) && factory(decl.initializer)
  }
  function api(node: ts.Expression, depth = 0): { name: string; registered: boolean } | undefined {
    if (depth > 8) return
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const key = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isStringLiteral(node.argumentExpression)
          ? node.argumentExpression.text
          : ''
      if (key === 'setTimeout' || key === 'setInterval') return { name: key, registered: binding(node.expression) }
    }
    if (!ts.isIdentifier(node)) return
    const decl = declaration(node)
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer) return api(decl.initializer, depth + 1)
    if (decl && ts.isBindingElement(decl)) {
      const key = decl.propertyName?.getText() ?? decl.name.getText()
      const owner = decl.parent.parent
      if (key === 'setTimeout' || key === 'setInterval')
        return { name: key, registered: ts.isVariableDeclaration(owner) && factory(owner.initializer) }
    }
    if (decl && ts.isImportSpecifier(decl)) {
      const name = (decl.propertyName ?? decl.name).text
      if (name === 'setTimeout' || name === 'setInterval') return { name, registered: false }
    }
    if (node.text === 'setTimeout' || node.text === 'setInterval') return { name: node.text, registered: false }
  }
  for (const file of files) {
    const tree = program.getSourceFile(file)!
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node)) {
        // Socket idle deadlines are native socket state, not JS intervals.
        // This exact CONNECT-only site is inventoried in runtime diagnostics.
        if (
          path.relative(SRC, file).split(path.sep).join('/') === 'core/proxy/native-mitm.ts' &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.getText(tree) === 'clientSock.setTimeout'
        )
          return
        const timer = api(node.expression)
        if (timer && !timer.registered)
          violations.push(`${path.basename(file)}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
  }
  return violations
}

describe('periodic timers', () => {
  afterEach(() => vi.useRealTimers())

  it('rejects raw, aliased, global and shadowed clocks despite an unrelated registration', () => {
    const file = path.join(SRC, 'timer-registration-fixture.ts')
    const source = [
      "import { registeredTimers } from './utils/registered-timers'",
      "const { setTimeout: deadline } = registeredTimers('test')",
      'deadline(() => {}, 10)',
      "const clocks = registeredTimers('test')",
      'clocks.setTimeout(() => {}, 10)',
      'setInterval(() => {}, 10)',
      'globalThis.setTimeout(() => {}, 10)',
      'const hidden = globalThis.setInterval; hidden(() => {}, 10)',
      "globalThis['setTimeout'](() => {}, 10)",
      'function f(setTimeout: Function) { setTimeout(() => {}, 10) }',
      'const { setTimeout: alias } = globalThis; alias(() => {}, 10)',
    ].join('\n')
    expect(timerViolations([file], { [file]: source })).toEqual(
      [6, 7, 8, 9, 10, 11].map((line) => `timer-registration-fixture.ts:${line}`),
    )
  })

  it('all native timers are attributed, including recursive deadlines', () => {
    const files = sources(SRC).filter((file) => {
      const relative = path.relative(SRC, file).split(path.sep).join('/')
      // The factory owns native creation; dev-cli imports a startup promise delay.
      return relative !== 'core/utils/registered-timers.ts' && relative !== 'core/pty/dev-cli.ts'
    })
    expect(timerViolations(files)).toEqual([])
  }, 30_000)

  it('every raw setInterval in the server is a listed process-wide one', () => {
    const raw = sources(SRC)
      .filter((file) => /\bsetInterval\s*\(/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file).split(path.sep).join('/'))
      .sort()
    // A new per-session interval must use periodic(); a new process-wide one is listed here with its reason.
    expect(raw).toEqual(Object.keys(PROCESS_WIDE).sort())
  })

  it('members of one kind share one interval, counted by kind and gone when cleared', () => {
    vi.useFakeTimers()
    const before = periodicIntervals()
    const runs: string[] = []
    const members = ['a', 'b', 'c'].map((name) => periodic('test.kind', 1000, () => runs.push(name)))
    const other = periodic('test.other', 1000, () => runs.push('other'))
    expect(periodicIntervals()).toBe(before + 2)
    expect(periodicCounts()['test.kind']).toBe(3)
    vi.advanceTimersByTime(1000)
    expect(runs.sort()).toEqual(['a', 'b', 'c', 'other'])
    members[0]!.clear()
    members[0]!.clear()
    expect(periodicCounts()['test.kind']).toBe(2)
    members[1]!.clear()
    members[2]!.clear()
    other.clear()
    expect(periodicCounts()['test.kind']).toBeUndefined()
    expect(periodicIntervals()).toBe(before)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a failing member does not stop the others of its kind', () => {
    vi.useFakeTimers()
    let ran = 0
    const failing = periodic('test.failing', 50, () => {
      throw new Error('boom')
    })
    const healthy = periodic('test.failing', 50, () => ran++)
    vi.advanceTimersByTime(100)
    expect(ran).toBe(2)
    failing.clear()
    healthy.clear()
  })
})
