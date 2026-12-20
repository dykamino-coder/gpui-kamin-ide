// Code outside an engine's driver asks the engine's capabilities
// (shared/engine-capabilities.ts), never its name: a branch like
// `engine === 'codex'` sends a newly registered engine down the other side
// unnoticed. This scan fails on a new one.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ENGINE_CAPABILITIES, capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { ADMIN_ENGINES } from './engines'

const BRIDGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const ROOTS = ['server/src', 'extension/src', 'webview/src', 'webview/shared']
const NAME = String.raw`['"](?:claude|codex|antigravity|agy)['"]`
const COMPARED = new RegExp(String.raw`[!=]==?\s*${NAME}|${NAME}\s*[!=]==?`)
const CASE = new RegExp(String.raw`\bcase\s+${NAME}\s*:`)
const HELPER = /\bis(?:Claude|Codex|Antigravity|Agy)(?:Engine|Session|Chat|Tab)?\s*\(/

/** A driver is a file or folder named after its engine (codex/, claude-*.ts,
 *  antigravity-*.ts, agy-*.ts): it may know its own name. */
const DRIVER = /(?:^|[/._-])(?:claude|codex|antigravity|agy)(?:[/._-]|$)/i

/** TRANSITIONAL: only shrinks; empty now. */
const ALLOWED: Record<string, number> = {}

/** Name branches on one source line; comments do not count. */
function nameBranches(line: string): number {
  const code = line.replace(/\/\/.*$/, '').trim()
  if (!code || code.startsWith('*') || code.startsWith('/*')) return 0
  if (CASE.test(code) || HELPER.test(code)) return 1
  // A compared engine name only counts against an engine-ish expression; data
  // that merely looks like a name (a rate bucket `id === 'codex'`, `?probe=codex`)
  // is the driver's protocol, not a branch on the engine.
  return COMPARED.test(code) && /engine|\bkind\b/i.test(code) ? 1 : 0
}

function sources(root: string): string[] {
  const dir = path.join(BRIDGE, root)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((name) => `${root}/${name.replaceAll('\\', '/')}`)
    .filter(
      (file) =>
        /\.(?:ts|tsx|mts)$/.test(file) &&
        !/\.(?:test|spec|e2e)\.|\.d\.ts$|\/(?:node_modules|dist|__tests__|test|fixtures?)\//.test(file),
    )
}

/** The scanned files, listed once at collection. The scan reads every one of
 *  them: its time grows with the tree and with the machine's load, so its
 *  budget is per file (25 ms each; the whole scan takes 0.2 s idle), not
 *  the default 5 s that a loaded CI mirror once ran past. */
const FILES = ROOTS.flatMap(sources)
const SCAN_BUDGET_MS = 5_000 + FILES.length * 25

describe('engine name branches', () => {
  it('stay inside the engine drivers', { timeout: SCAN_BUDGET_MS }, () => {
    const found: Record<string, number> = {}
    for (const file of FILES) {
      if (DRIVER.test(file.slice(file.indexOf('/src/') + 1))) continue
      const count = fs
        .readFileSync(path.join(BRIDGE, file), 'utf8')
        .split('\n')
        .reduce((sum, line) => sum + nameBranches(line), 0)
      if (count) found[file] = count
    }
    expect(found).toEqual(ALLOWED)
  })

  it('recognises a name branch and leaves capability queries and protocol data alone', () => {
    expect(nameBranches("if (session.engine === 'codex') return")).toBe(1)
    expect(nameBranches("const x = 'antigravity' !== kind")).toBe(1)
    expect(nameBranches("  case 'claude':")).toBe(1)
    expect(nameBranches('if (isCodexSession(s)) return')).toBe(1)
    expect(nameBranches("if (capabilitiesOf(session.engine)?.hookMark === 'codexToolHook') x()")).toBe(0)
    expect(nameBranches("scope: bucket.id === 'codex' ? 'All models' : ''")).toBe(0)
    expect(nameBranches("// a branch like engine === 'codex' elsewhere")).toBe(0)
  })
})

describe('engine capabilities', () => {
  it('belong to every registered engine, read absent as Claude and unknown as none', () => {
    expect(ADMIN_ENGINES.map((engine) => engine.id).sort()).toEqual(Object.keys(ENGINE_CAPABILITIES).sort())
    for (const engine of ADMIN_ENGINES) expect(engine.capabilities).toBe(ENGINE_CAPABILITIES[engine.id])
    expect(capabilitiesOf(undefined)).toBe(ENGINE_CAPABILITIES.claude)
    expect(capabilitiesOf(null)).toBe(ENGINE_CAPABILITIES.claude)
    expect(capabilitiesOf('newer-engine')).toBeNull()
    expect(capabilitiesOf('toString')).toBeNull()
    expect(capabilitiesOf({ unknown: 'x' })).toBeNull()
  })

  it('keep an unverified fact apart from a checked no', () => {
    expect(ENGINE_CAPABILITIES.codex.bareRenameRejected).toBe('unverified')
    expect(ENGINE_CAPABILITIES.claude.bareRenameRejected).toBe(false)
    expect(ENGINE_CAPABILITIES.antigravity.transcriptSuccessors).toBe(false)
    expect(ENGINE_CAPABILITIES.codex.transcriptSuccessors).toBe('unverified')
  })
})
