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
const MECHANISM = 'extensions/claude-bridge/server/src/shared/process-tree.ts'
// Running the tool (test doubles and assertions only name it).
const RUNS_TASKKILL = /\b(spawn|spawnSync|execFile|execFileSync|exec|execSync|run)\(\s*['"`]taskkill\b/

function sources(dir: string): string[] {
  const full = path.join(repo, dir)
  if (!fs.existsSync(full)) return []
  return fs.readdirSync(full, { withFileTypes: true, recursive: true }).flatMap((entry) => {
    if (!entry.isFile() || !/\.(ts|tsx|mjs|cjs|js)$/.test(entry.name)) return []
    const file = path.join(entry.parentPath, entry.name)
    if (file.includes(`${path.sep}node_modules${path.sep}`)) return []
    return [path.relative(repo, file).split(path.sep).join('/')]
  })
}

describe('stopping a process tree', () => {
  it('runs the Windows tree killer only in the shared mechanism', () => {
    const direct = roots
      .flatMap(sources)
      .filter((file) => file !== MECHANISM)
      .filter((file) => RUNS_TASKKILL.test(fs.readFileSync(path.join(repo, file), 'utf8')))
    expect(direct).toEqual([])
  })

  it.each([
    'extensions/claude-bridge/server/src/core/codex/app-server.ts',
    'extensions/claude-bridge/extension/src/main/hooks/executor.ts',
    'extensions/claude-bridge/extension/src/main/plugin-monitors.ts',
    'extensions/claude-bridge/extension/src/main/mcp/tools/shell.ts',
    'extensions/claude-bridge/extension/src/main/mcp/tools/shell-foreground.ts',
    'src/kamin-host/exthost-bridge/parent.ts',
    'src/kamin-host/services/pty-sessions.ts',
    'extensions/claude-bridge/workspace/test/fixtures/runtime-process.ts',
    'extensions/claude-bridge/workspace/test/headless.test.ts',
    'extensions/claude-bridge/workspace/test/session-restart.test.ts',
    'extensions/claude-bridge/workspace/test/terminal-fixture.ts',
  ])('%s stops its trees through the shared mechanism', (file) => {
    const text = fs.readFileSync(path.join(repo, file), 'utf8')
    expect(text).toMatch(
      /import \{[^}]*\bendProcessTree(Sync)?\b[^}]*\} from '[./]+[^']*shared\/process-tree(\.js)?'|from "[./]+[^"]*shared\/process-tree\.js"/,
    )
    expect(text).toMatch(/\bendProcessTree(Sync)?\(/)
  })
})
