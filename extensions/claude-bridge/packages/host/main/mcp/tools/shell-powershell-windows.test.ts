import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../../plugins/enabled', () => ({ listEnabledPluginBinDirs: async () => [] }))
const fixture = vi.hoisted(() => ({ executable: '' }))
vi.mock('../../utils/command-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/command-runtime')>()),
  findPowerShellExecutable: async () => fixture.executable,
}))
const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true })
  vi.resetModules()
})
// Each case starts PowerShell several times; a start costs seconds on a loaded
// machine (a cargo build alongside). Budgets are per start, not per case.
const START_MS = 20_000
const engines = [
  ['Windows PowerShell 5.1', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'],
  ['PowerShell 7', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'],
]

for (const [name, executable] of engines) {
  it.skipIf(process.platform !== 'win32' || !fs.existsSync(executable))(
    `${name}: UTF-8 cmdlets, native commands, git and stderr in foreground and background`,
    async () => {
      fixture.executable = executable
      const { powerShellExecute } = await import('./shell')
      const { localBackgroundShellSnapshot } = await import('./shell-background-panel')
      const { readBackgroundOutput } = await import('./shell-background-tools')
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-powershell-путь [Бридж] 🏠-'))
      directories.push(directory)
      const git = (args: string[]) => execFileSync('git', args, { cwd: directory, windowsHide: true })
      git(['init', '--quiet'])
      git([
        '-c',
        'user.name=Bridge Test',
        '-c',
        'user.email=bridge@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'Русский коммит',
      ])
      const command =
        "Write-Output 'Привет'; cmd /d /c echo привет; git --no-pager log -1 --format=%s; [Console]::Error.WriteLine('Ошибка'); Write-Error 'Сбой' -ErrorAction Continue"
      const check = (text: string) => {
        // Windows PowerShell wraps Write-Error at the console width, including the script path.
        expect(text).toMatch(/С(?:\r?\n)?б(?:\r?\n)?о(?:\r?\n)?й/)
        for (const expected of ['Привет', 'привет', 'Русский коммит', 'Ошибка'])
          expect(text).toContain(expected)
        expect(text).not.toContain('\ufffd')
      }
      const streamed: string[] = []
      const result = await powerShellExecute({ command }, { cwd: directory, onOutput: (s) => streamed.push(s) })
      check(result.content[0].text)
      check(streamed.join(''))
      await powerShellExecute({ command, run_in_background: true }, { cwd: directory, tabId: name })
      await vi.waitFor(() => expect(localBackgroundShellSnapshot(name)[0]?.running).toBe(false), { timeout: START_MS })
      const shell = localBackgroundShellSnapshot(name)[0]
      expect(shell.command).toBe(command)
      check(shell.output)
      check((await readBackgroundOutput({ bash_id: shell.id.slice(6) }, { tabId: name })).content[0].text)

      // Prefixing must preserve explicit exit, native LASTEXITCODE and terminating errors.
      const exit = await powerShellExecute({
        command: '(Get-Location).Path; cmd /d /c exit 7; Write-Output $LASTEXITCODE; exit $LASTEXITCODE',
      }, { cwd: directory })
      expect(exit.content[0].text.replaceAll('\r\n', '\n')).toBe(`Exit code 7\n${directory}\n7`)
      await powerShellExecute(
        { command: 'cmd /d /c exit 7; Write-Output $LASTEXITCODE; exit $LASTEXITCODE', run_in_background: true },
        { tabId: name },
      )
      await vi.waitFor(() => expect(localBackgroundShellSnapshot(name).at(-1)?.running).toBe(false), {
        timeout: START_MS,
      })
      const exited = localBackgroundShellSnapshot(name).at(-1)!
      const status = (await readBackgroundOutput({ bash_id: exited.id.slice(6) }, { tabId: name })).content[0].text
      expect(status).toMatch(/exited \(code 7\)[\s\S]*7/)
      const failure = await powerShellExecute({ command: "throw 'Ошибка'; Write-Output 'unreachable'" })
      expect(failure.content[0].text).toContain('Ошибка')
      expect(failure.content[0].text).toMatch(/^Exit code 1\n/)
      expect(failure.content[0].text).not.toContain('unreachable\r\n')
    },
    // Five PowerShell starts (three foreground, two background) and two git runs.
    6 * START_MS,
  )

  it.skipIf(process.platform !== 'win32' || !fs.existsSync(executable))(
    `${name}: exit and final-command errors flush pending table rows to both outputs`,
    async () => {
      fixture.executable = executable
      const { powerShellExecute } = await import('./shell')
      const objects = "1..2 | ForEach-Object { [pscustomobject]@{ Index = $_; Name = 'row' + $_ } }"
      for (const [end, code] of [['exit 0', 0], ['exit 7', 7], ['Write-Error test -ErrorAction SilentlyContinue', 1], ["throw 'test'", 1]] as const) {
        const output: string[] = []
        const result = await powerShellExecute({ command: `${objects}; 'tail'; ${end}` }, {
          onOutput: (chunk) => output.push(chunk),
        })
        expect(result.exitCode).toBe(code)
        expect(Boolean(result.isError)).toBe(code !== 0)
        if (code) expect(result.content[0].text).toContain(`Exit code ${code}`)
        for (const text of [result.content[0].text, output.join('')]) {
          expect(text.match(/Index Name/g)).toHaveLength(1)
          expect(text).toMatch(/row1[\s\S]*row2[\s\S]*tail/)
        }
      }
    },
    4 * START_MS,
  )

  it.skipIf(process.platform !== 'win32' || !fs.existsSync(executable))(
    `${name}: exit code 1 of a last statement whose failure is not in the output names it`,
    async () => {
      fixture.executable = executable
      const { powerShellExecute } = await import('./shell')
      const missing = path.join(os.tmpdir(), 'bridge-missing-folder-' + process.pid)
      const text = async (command: string) => {
        const result = await powerShellExecute({ command })
        expect(result.exitCode).toBe(1)
        return result.content[0].text.replaceAll('\r\n', '\n')
      }
      // Suppressed by the command itself: no error record exists to quote.
      expect(await text(`Write-Output a; Get-ChildItem '${missing}' -ErrorAction Ignore`)).toBe(
        `Exit code 1\na\n[Exit code 1: the last statement \`Get-ChildItem '${missing}' -ErrorAction Ignore\` failed; ` +
          'its error was suppressed, so PowerShell kept no error record.]',
      )
      // Suppressed output, kept record: the record is quoted.
      expect(await text(`$x = Get-Item '${missing}' -ErrorAction SilentlyContinue`)).toMatch(
        /^Exit code 1\n\[Exit code 1: the last statement `\$x = Get-Item '[^']+' -ErrorAction SilentlyContinue` failed with Get-Item: .+ \(its error output was suppressed\)\.\]$/,
      )
      // A native program: PowerShell reports 1, the result names its own code.
      expect(await text('Write-Output a; cmd /d /c exit 3')).toBe(
        'Exit code 1\na\n[Exit code 1: the last statement `cmd /d /c exit 3` exited with code 3.]',
      )
      // An error already in the output explains itself: nothing is added.
      expect(await text("Write-Output a; Write-Error 'boom'")).not.toContain('[Exit code 1:')
      // A suppressed failure before a later statement is not the command's status.
      expect((await powerShellExecute({ command: `Get-ChildItem '${missing}' -ErrorAction Ignore; 'b'` })).exitCode).toBe(0)
    },
    5 * START_MS,
  )

  it.skipIf(process.platform !== 'win32' || !fs.existsSync(executable))(
    `${name}: buffered output keeps every line, one table header, live streaming and host order`,
    async () => {
      fixture.executable = executable
      const { powerShellExecute } = await import('./shell')
      const many = await powerShellExecute({ command: '1..10000' })
      const lines = many.content[0].text.split(/\r?\n/).filter(Boolean)
      expect(lines).toHaveLength(10000)
      expect(lines.at(-1)).toBe('10000')

      // One formatter for the whole output: a table split across flushes keeps one header.
      const table = await powerShellExecute({
        command: "1..400 | ForEach-Object { [pscustomobject]@{ Index = $_; Name = 'n' + $_ } }",
      })
      expect(table.content[0].text.match(/Index Name/g)).toHaveLength(1)

      // Output written before a pause reaches the live stream before the command ends.
      const stamps: Array<[string, number]> = []
      const started = Date.now()
      const slow = await powerShellExecute(
        { command: "Write-Output 'first'; Start-Sleep -Milliseconds 1500; Write-Output 'second'" },
        { onOutput: (s) => stamps.push([s, Date.now() - started]) },
      )
      const first = stamps.find(([s]) => s.includes('first'))
      const second = stamps.find(([s]) => s.includes('second'))
      expect(first).toBeDefined()
      expect(second![1] - first![1]).toBeGreaterThan(1000)
      expect(slow.content[0].text).toMatch(/first\r?\nsecond/)

      // Host output and pipeline output keep their order.
      const mixed = await powerShellExecute({ command: "1..3 | ForEach-Object { $_; Write-Host ('h' + $_) }" })
      expect(mixed.content[0].text.replace(/\r/g, '')).toContain('1\nh1\n2\nh2\n3\nh3')

      // [Environment]::Exit() right after the output still delivers all of it.
      const exited = await powerShellExecute({ command: '1..2000; [Environment]::Exit(4)' })
      expect(exited.exitCode).toBe(4)
      expect(exited.content[0].text).toBe('Exit code 4\n' + Array.from({ length: 2000 }, (_, i) => i + 1).join('\r\n'))
      const quick = await powerShellExecute({ command: '1..3; [Environment]::Exit(0)' })
      expect(quick.content[0].text).toBe('1\r\n2\r\n3')

      // stderr and stdout share one stream in their order, as in native PowerShell.
      const ordered = await powerShellExecute({
        command: "[Console]::Error.WriteLine('e1'); Write-Output 'o1'; [Console]::Error.WriteLine('e2'); exit 2",
      })
      expect(ordered.content[0].text).toBe('Exit code 2\ne1\r\no1\r\ne2')
      expect((await powerShellExecute({ command: '$null' })).content[0].text).toBe('(PowerShell completed with no output)')
      if (name === 'PowerShell 7') {
        // The host's own error view, byte for byte as native PowerShell 2.1.322 returns it.
        expect((await powerShellExecute({ command: "throw 'boom'" })).content[0].text).toBe('Exit code 1\nException: boom')
        expect((await powerShellExecute({ command: "Write-Output before\nthrow \"boom two\"" })).content[0].text).toBe(
          'Exit code 1\nbefore\r\nException: \r\nLine |\r\n   2 |  throw "boom two"\r\n     |  ~~~~~~~~~~~~~~~~\r\n     | boom two',
        )
      }
    },
    // Up to ten PowerShell starts (two more for PowerShell 7's error view).
    10 * START_MS,
  )
}
