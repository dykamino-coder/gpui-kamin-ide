import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionConfig } from '../types/pty'

const paths = vi.hoisted(() => ({ home: '' }))
vi.mock('../sync/storage', async (original) => ({
  ...(await original<typeof import('../sync/storage')>()),
  getUserSyncDir: (owner: string) => path.join(paths.home, owner, 'user'),
  getProjectSyncDir: (owner: string) => path.join(paths.home, owner, 'project'),
}))

const { fileOfCall, ruleIsFor, rulePatterns, syncedRules } = await import('./rule-files')
const { sessionInstructions } = await import('./session-instructions')
const { noteSyncedInstructionsUpdated, recordInitialSyncedInstructions, syncedInstructionsBaseline } =
  await import('./instruction-note')

it('keeps PowerShell displays outside conditional rule activation', () => {
  for (const command of ['Get-Content src/get.txt', 'type src/type.txt'])
    expect(fileOfCall('PowerShell', { command }, 'file text')).toBeUndefined()
})

function put(owner: 'user' | 'project', name: string, text: string) {
  const file = path.join(paths.home, 'me', owner, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
beforeEach(() => {
  paths.home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-rules-'))
})
afterEach(async () => {
  const { invalidateRules } = await import('../sync/rule-index')
  invalidateRules(path.join(paths.home, 'me', 'user'))
  fs.rmSync(paths.home, { recursive: true, force: true })
})

it('indexes personal rules once, ignores plugin rules and invalidates on publication', async () => {
  put('user', 'rules/own.md', 'personal')
  put('user', 'plugins/demo/rules/own.md', 'PLUGIN_ALWAYS')
  put('user', 'plugins/demo/rules/code.md', '---\npaths: [src/**]\n---\nPLUGIN_TS')
  const initial = sessionInstructions({ cwd: '/work', bearerHash: 'me' }, 'codex')
  expect(initial).toContain('personal')
  expect(initial).not.toContain('PLUGIN_ALWAYS')
  expect(initial).not.toContain('PLUGIN_TS')
  const reads = vi.spyOn(fs, 'readFileSync')
  try {
    for (let i = 0; i < 20; i++) expect(syncedRules('me', '/work').map((r) => r.text)).toEqual(['personal'])
    expect(reads.mock.calls.filter(([file]) => String(file).endsWith('.md'))).toHaveLength(0)
  } finally {
    reads.mockRestore()
  }
  put('project', 'plugins.json', '[]')
  put('user', 'rules/own.md', 'changed')
  const { invalidateRules } = await import('../sync/rule-index')
  invalidateRules(path.join(paths.home, 'me', 'project'))
  invalidateRules(path.join(paths.home, 'me', 'user'))
  expect(syncedRules('me', '/work').map((r) => r.text)).toEqual(['changed'])
})
describe('which files a rule is for', () => {
  it.each([
    ['src/**/*.ts', '/work', '/work/src/a/b.ts', true],
    ['src/**/*.ts', '/work', 'src/a/b.ts', true],
    ['./src/*.ts', '/work', '/work/src/a.ts', true],
    ['*.md', '/work', '/work/docs/a.md', false],
    ['src/**', '/work', '/elsewhere/src/a.ts', false],
    ['src/**', '/work', '/work/../elsewhere/src/a.ts', false],
    ['/etc/*.conf', '/work', '/etc/a.conf', true],
    ['src\\**\\*.ts', 'C:\\Work', 'c:\\work\\SRC\\a\\b.ts', true],
    ['src/*.ts', '/work', '/work/SRC/a.ts', false],
    ['*.ts', '/work/[old] (copy)', '/work/[old] (copy)/a.ts', true],
  ])('%s in %s for %s: %s', (pattern, cwd, file, expected) => {
    expect(ruleIsFor(rulePatterns({ paths: pattern }), cwd, file)).toBe(expected)
  })

  it('reads one glob, a list and alternatives in braces', () => {
    expect(rulePatterns({})).toEqual([])
    expect(rulePatterns({ paths: 'a.ts' })).toEqual(['a.ts'])
    expect(rulePatterns({ paths: ['src/**/*.{ts,tsx}', 'lib\\*.js'] })).toEqual([
      'src/**/*.ts',
      'src/**/*.tsx',
      'lib/*.js',
    ])
  })

  it('takes the file only from the tools that read or change one', () => {
    expect(fileOfCall('Edit', { file_path: 'a' })).toBe('a')
    expect(fileOfCall('NotebookEdit', { notebook_path: 'b' })).toBe('b')
    expect(fileOfCall('Bash', { command: 'cat a' })).toBeUndefined()
    expect(fileOfCall('Read', undefined)).toBeUndefined()
  })
})

describe('the rules of a chat', () => {
  it("gives the person's rules before the project's, which replace those with the same name", () => {
    put('user', 'rules/style.md', 'user style')
    put('user', 'rules/a/tests.md', 'user tests')
    put('user', 'rules/notes.txt', 'not a rule')
    put('project', 'rules/style.md', '---\npaths: src/**\n---\nproject style')
    expect(syncedRules('me', '/work')).toEqual([
      { name: 'a/tests.md', owner: 'user', patterns: [], text: 'user tests' },
      { name: 'style.md', owner: 'project', patterns: ['src/**'], text: 'project style' },
    ])
    expect(syncedRules('me', undefined).map((rule) => rule.text)).toEqual(['user tests', 'user style'])
  })

  it('names a rule it cannot read, and does not fall back to the rule it replaces', () => {
    put('user', 'rules/style.md', 'user style')
    put('project', 'rules/style.md', '---\npaths: "src/{ts}"\n---\nproject style')
    const rejected: string[] = []
    expect(syncedRules('me', '/work', (source, error) => rejected.push(`${source}: ${String(error)}`))).toEqual([])
    expect(rejected).toEqual([expect.stringContaining('rules/style.md: Error: Unsupported rule glob: src/{ts}')])
    // A deterministic syntax diagnostic belongs to the snapshot, unlike an I/O error.
    const reads = vi.spyOn(fs, 'readFileSync')
    try {
      const replay = vi.fn()
      expect(syncedRules('me', '/work', replay)).toEqual([])
      expect(replay).toHaveBeenCalledOnce()
      expect(reads).not.toHaveBeenCalled()
    } finally {
      reads.mockRestore()
    }
  })
})

describe('rules in the instructions of an engine', () => {
  const config: SessionConfig = { cwd: '/work', bearerHash: 'me' }
  beforeEach(() => {
    put('user', 'CLAUDE.md', 'USER-MD')
    put('user', 'rules/own.md', 'USER-RULE uses mcp__user-tools__Read')
    put('project', 'CLAUDE.md', 'PROJECT-MD')
    put('project', 'rules/always.md', 'PROJECT-RULE')
    put('project', 'rules/api.md', '---\npaths: [src/api/**]\n---\nAPI-RULE')
  })

  it("puts each owner's rules after their CLAUDE.md, and only names the rules for certain files", () => {
    const text = sessionInstructions(config, 'codex')
    const order = ['USER-MD', 'USER-RULE', 'PROJECT-MD', 'PROJECT-RULE', '- project, rules/api.md: `src/api/**`']
    const places = order.map((part) => text.indexOf(part))
    expect(places.every((place) => place > 0)).toBe(true)
    expect(places).toEqual([...places].sort((a, b) => a - b))
    expect(text).not.toContain('API-RULE')
    expect(text).not.toContain('mcp__user-tools__')
  })

  it('does not repeat them to an engine that reads the rule files itself', () => {
    const text = sessionInstructions(config, 'antigravity')
    expect(text).toContain('PROJECT-MD')
    expect(text).not.toContain('RULE')
    const session = { bearerHash: 'me', cwd: '/work', engine: 'antigravity' } as Parameters<
      typeof noteSyncedInstructionsUpdated
    >[0]
    recordInitialSyncedInstructions(session, syncedInstructionsBaseline('me', '/work', 'antigravity'))
    put('user', 'rules/own.md', 'CHANGED')
    expect(noteSyncedInstructionsUpdated(session)).toBe(false)
  })
})
