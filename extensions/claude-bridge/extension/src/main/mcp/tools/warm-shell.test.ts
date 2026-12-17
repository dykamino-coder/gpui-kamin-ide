import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { bashExecute, powerShellExecute } from './shell'
import { disposeShellSnapshot } from '@kamin/bridge-host/main/mcp/tools/shell-snapshot'
import { disposeWarmShells } from '@kamin/bridge-host/main/mcp/tools/warm-shell'
import { findPowerShellExecutable } from '@kamin/bridge-host/main/utils/command-runtime'
import { executeHook } from '@kamin/bridge-host/main/hooks/executor'

// A pre-started shell must be indistinguishable from a cold one: same folder,
// empty stdin, no positional parameters, exit status and stderr intact.
const text = (r: { content: Array<{ text?: string }> }): string => r.content.map((c) => c.text ?? '').join('')
afterAll(() => disposeWarmShells())
afterAll(disposeShellSnapshot)

// Let the Windows standby timer fire so these checks also exercise the waiting process.
async function waitForRefill() {
  if (process.platform === 'win32') await new Promise(resolve => setTimeout(resolve, 200))
}

const pwsh = await findPowerShellExecutable().catch(() => null)

describe('warm shell pool', () => {
  it.runIf(pwsh)('does not run a command from the temporary folder when its project disappears', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-missing-'))
    try {
      expect((await powerShellExecute({ command: 'Write-Output ready' }, { cwd })).exitCode).toBe(0)
      await waitForRefill()
      const r = await powerShellExecute({ command: 'Write-Output must-never-run' }, { cwd: path.join(cwd, 'gone') })
      expect(text(r)).not.toContain('must-never-run')
      expect(r.isError).toBe(true)
    } finally {
      disposeWarmShells()
      fs.rmdirSync(cwd)
    }
  }, 30_000)

  it.runIf(process.platform !== 'win32')('uses a cold process for a multiline Unix directory', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-\n-folder-'))
    try {
      expect((await bashExecute({ command: 'true' }, { cwd: os.tmpdir() })).exitCode).toBe(0)
      const r = await bashExecute({ command: 'pwd -P' }, { cwd })
      expect(text(r)).toContain(fs.realpathSync(cwd))
      expect(r.exitCode).toBe(0)
    } finally {
      disposeWarmShells()
      fs.rmdirSync(cwd)
    }
  }, 30_000)

  it('runs consecutive Bash calls with cold-start semantics', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-bash-'))
    try {
      const outputs: string[] = []
      for (let i = 0; i < 3; i++) {
        const r = await bashExecute({ command: `echo run${i}; echo "args=$#"; cat; pwd -P; echo err >&2; exit ${i}` }, { cwd })
        outputs.push(text(r))
        expect(r.exitCode).toBe(i)
      }
      for (const [i, out] of outputs.entries()) {
        expect(out).toContain(`run${i}\nargs=0\n`)
        expect(out).toContain(path.basename(cwd))
        expect(out).toMatch(/\nerr$/)
      }
    } finally {
      disposeWarmShells()
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  }, 60_000)

  it.runIf(pwsh)('uses one private script per long PowerShell command and removes it', async () => {
    disposeWarmShells()
    const open = vi.spyOn(fs, 'openSync')
    try {
      for (const value of ['первый', 'второй']) {
        if (value === 'второй') await waitForRefill()
        open.mockClear()
        const command = `# ${'x'.repeat(40_000)}\nWrite-Output '${value}'`
        const result = await powerShellExecute({ command }, { cwd: os.tmpdir() })
        expect(result.exitCode).toBe(0)
        expect(text(result)).toContain(value)
        const files = open.mock.calls.map(([name]) => String(name))
          .filter((name) => path.basename(name).startsWith(`cmd-${process.pid}-`) && name.endsWith('.ps1'))
        expect(files).toHaveLength(1)
        expect(fs.existsSync(files[0]!)).toBe(false)
      }
    } finally {
      open.mockRestore()
      disposeWarmShells()
    }
  }, 30_000)

  it.runIf(pwsh)('runs consecutive PowerShell calls with their exit status', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-pwsh-Проект [Бридж] 🏠-'))
    try {
      for (let i = 0; i < 3; i++) {
        if (i === 1) await waitForRefill()
        const r = await powerShellExecute({ command: `Write-Output "run${i}"; (Get-Location).Path; exit ${i}` }, { cwd })
        expect(text(r)).toContain(`run${i}`)
        expect(text(r)).toContain(path.basename(cwd))
        expect(r.exitCode).toBe(i)
      }
    } finally {
      disposeWarmShells()
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  }, 60_000)

  it('runs consecutive Bash hooks with their JSON input, folder, stderr and exit status', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-hook-'))
    try {
      for (let i = 0; i < 3; i++) {
        const r = await executeHook(
          {
            type: 'hook:execute', requestId: `h${i}`, sessionId: 's', hookId: 'k', event: 'PreToolUse',
            command: `cat; echo; pwd -P; echo err >&2; exit ${i * 2}`,
            payload: { hook_event_name: 'PreToolUse', n: i },
            timeoutMs: 30_000,
          } as Parameters<typeof executeHook>[0],
          cwd,
        )
        expect(r.exitCode).toBe(i * 2)
        expect(r.stdout).toContain(`"n":${i}`)
        expect(r.stdout).toContain(path.basename(cwd))
        expect(r.stderr).toContain('err')
      }
    } finally {
      disposeWarmShells()
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  }, 60_000)
})