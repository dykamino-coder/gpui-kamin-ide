// One mechanism stops process trees (process-tree.ts). No product or test code
// runs the Windows tree killer itself: a direct `taskkill /T` waits on WMI and
// hangs with it.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..')
const roots = [
  'extensions/claude-bridge/server/src',
  'extensions/claude-bridge/server/test-support',
  'extensions/claude-bridge/extension/src',
  'extensions/claude-bridge/workspace/src',
  'extensions/claude-bridge/workspace/test',
  'src/kamin-host',
]
const MECHANISM = 'extensions/claude-bridge/packages/host/process-tree.ts'
// Running the tool (test doubles and assertions only name it).
const RUNS_TASKKILL = /\b(spawn|spawnSync|execFile|execFileSync|exec|execSync|run)\(\s*['"`]taskkill\b/

// Installed and built trees are not sources: the walk never enters them (a
// local server/src holds tens of thousands of dependency files).
const NOT_SOURCES = new Set(['node_modules', 'dist', 'build', 'coverage'])

/** Source files under `dir`, relative to the repository, in one pruned walk. */
function sources(dir: string): string[] {
  const found: string[] = []
  const walk = (full: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(full, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const file = path.join(full, entry.name)
      if (entry.isDirectory()) {
        if (!NOT_SOURCES.has(entry.name) && !entry.name.startsWith('.')) walk(file)
      } else if (entry.isFile() && /\.(ts|tsx|mjs|cjs|js)$/.test(entry.name))
        found.push(path.relative(repo, file).split(path.sep).join('/'))
    }
  }
  walk(path.join(repo, dir))
  return found
}

// Read at collection: walking several thousand files is the setup, not the
// rule under test, and must not spend the test's own time budget on a loaded
// machine.
const runsTaskkillDirectly = roots
  .flatMap(sources)
  .filter((file) => file !== MECHANISM)
  .filter((file) => RUNS_TASKKILL.test(fs.readFileSync(path.join(repo, file), 'utf8')))

describe('stopping a process tree', () => {
  it('runs the Windows tree killer only in the shared mechanism', () => {
    expect(runsTaskkillDirectly).toEqual([])
  })

  it.each([
    ['shell-background-tools.ts', 'stopBackgroundProcess', /\bawait stopBackgroundProcess\(child\)/],
    ['shell-background-panel.ts', 'disposeBackgroundProcess', /\bdisposeBackgroundProcess\(child\)/],
  ])('%s ends background commands through the shell tree helper', (file, helper, call) => {
    const text = fs.readFileSync(
      path.join(repo, 'extensions/claude-bridge/packages/host/main/mcp/tools', file),
      'utf8',
    )
    expect(text).toMatch(new RegExp(`import \\{[^}]*\\b${helper}\\b[^}]*\\} from '\\./shell-stop'`))
    expect(text).toMatch(call)
  })

  it.each(['packages/host/main/hooks/executor.ts', 'server/src/core/hooks/dispatcher.ts'])(
    '%s delegates timeouts to the shared hook process group',
    (file) => {
      const caller = fs.readFileSync(path.join(repo, 'extensions/claude-bridge', file), 'utf8')
      expect(caller).toContain("detached: process.platform !== 'win32'")
      expect(caller).toContain('return collectHookResult(proc, payload, start, timeoutMs)')
      const helper = fs.readFileSync(path.join(repo, path.dirname(MECHANISM), 'hook-process.ts'), 'utf8')
      expect(helper).toContain("import { endProcessTree } from './process-tree'")
      expect(helper).toContain('endProcessTree(proc)')
    },
  )

  it.each([
    'extensions/claude-bridge/server/src/core/codex/app-server.ts',
    'extensions/claude-bridge/packages/host/main/plugins/monitors/process.ts',
    'extensions/claude-bridge/packages/host/main/mcp/tools/shell-stop.ts',
    'extensions/claude-bridge/packages/host/main/mcp/tools/shell-foreground.ts',
    'src/kamin-host/exthost-bridge/child-port.ts',
    'extensions/claude-bridge/packages/host/pty-sessions.ts',
    'extensions/claude-bridge/workspace/test/fixtures/runtime-process.ts',
    'extensions/claude-bridge/workspace/test/fixtures/headless-sandbox.ts',
    'extensions/claude-bridge/workspace/test/fixtures/restart-host.ts',
    'extensions/claude-bridge/workspace/test/terminal-fixture.ts',
  ])('%s stops its trees through the shared mechanism', (file) => {
    const text = fs.readFileSync(path.join(repo, file), 'utf8')
    // The import names the one mechanism, by package name or by a path to it.
    const named = [...text.matchAll(/import \{[^}]*\bendProcessTree(?:Sync)?\b[^}]*\} from (['"])([^'"]+)\1/g)]
      .map((match) => match[2] ?? '')
      .map((specifier) => specifier === '@kamin/bridge-host/process-tree' ? MECHANISM
        : path.relative(repo, path.resolve(path.dirname(path.join(repo, file)), specifier))
          .split(path.sep).join('/').replace(/(\.js|\.ts)?$/, '.ts'))
    expect(named).toContain(MECHANISM)
    expect(text).toMatch(/\bendProcessTree(Sync)?\(/)
  })
})
