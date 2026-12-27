import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { bashExecute, powerShellExecute } from './shell'
import { killBackgroundShell, readBackgroundOutput } from './shell-background-tools'
import { backgroundShellSnapshot, localBackgroundShellSnapshot, stopBackgroundShellForOwner } from './shell-background-panel'

const mock = vi.hoisted(() => ({ foreground: vi.fn(), spawn: vi.fn(), bins: vi.fn(async () => [] as string[]) }))
vi.mock('./shell-foreground', () => ({
  runForegroundCommand: mock.foreground,
}))
vi.mock('node:child_process', () => ({ spawn: mock.spawn }))
vi.mock('./shell-snapshot', () => ({
  getOrCreateSnapshot: async () => null,
  wrapCommandWithSnapshot: (s: string) => s,
  shouldUseLoginShell: () => false,
}))
vi.mock('../../plugins/enabled', () => ({
  listEnabledPluginBinDirs: mock.bins,
}))
vi.mock('../../utils/command-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/command-runtime')>()),
  findBashExecutable: async () => 'bash',
  findPowerShellExecutable: async () => 'pwsh',
}))

describe('background task execution policy', () => {
  const shells = [['Bash', bashExecute], ['PowerShell', powerShellExecute]] as const
  it('keeps Windows legacy PowerShell attached so it executes its command', async () => {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      unref: vi.fn(),
      pid: undefined,
    })
    mock.spawn.mockReturnValue(proc)
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    try {
      await powerShellExecute({ command: 'Start-Sleep -Seconds 180', run_in_background: true })
      expect(mock.spawn.mock.lastCall?.[1]).toEqual([
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        expect.stringMatching(/^Set-Location -LiteralPath \(\[IO\.Directory\]::GetCurrentDirectory\(\)\) -ErrorAction Stop; Invoke-Expression \(\[System\.IO\.File\]::ReadAllText\('.+\.ps1'\)\)$/),
      ])
      expect(mock.spawn.mock.lastCall?.[1].join(' ')).not.toContain('Start-Sleep')
      expect(mock.spawn.mock.lastCall?.[2]).toMatchObject({ detached: false, windowsHide: true })
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it.each(shells)(
    '%s preserves the caller timeout for durable background commands',
    async (_name, execute) => {
      const signal = new AbortController().signal
      const onOutput = vi.fn()
      mock.foreground.mockResolvedValue({
        content: [{ type: 'text', text: 'complete output' }],
      })
      const deadline = Date.now() + 23 * 3600_000
      const result = await execute(
        { command: 'synthetic', run_in_background: true, timeout: 1 },
        { signal, taskDeadlineMs: deadline, onOutput, cwd: '/session project' },
      )
      expect(mock.foreground.mock.lastCall?.[2]).toBe(1)
      expect(mock.foreground.mock.lastCall?.slice(5, 8)).toEqual([signal, onOutput, '/session project'])
      expect(typeof mock.foreground.mock.lastCall?.[8]).toBe('function')
      // The command reaches the shell through a script file, never as argv.
      expect(mock.foreground.mock.lastCall?.[0]).not.toContain('synthetic')
      expect(result.content[0]?.text).toBe('complete output')
      await execute({ command: 'foreground', timeout: 99_000_000 })
      expect(mock.foreground.mock.lastCall?.[2]).toBe(1_800_000)
    },
  )
  for (const [name, execute] of shells)
    for (const background of [false, true])
      it.each([
        { timeout: 500, deadline: 86_400_000, expected: 500 },
        { timeout: undefined, deadline: 86_400_000, expected: 1_500_000 },
        { timeout: 99_000_000, deadline: 86_400_000, expected: 1_800_000 },
        { timeout: 500, deadline: 200, expected: 200 },
        { timeout: 0, deadline: 86_400_000, expected: 1 },
        { timeout: NaN, deadline: 86_400_000, expected: 1_500_000 },
      ])(`${name} background=${background} applies caller limit and independent deadline: %j`, async ({ timeout, deadline, expected }) => {
        const now = Date.now()
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
        mock.foreground.mockResolvedValue({ content: [{ type: 'text', text: 'done' }] })
        try {
          await execute({ command: 'synthetic', timeout, run_in_background: background }, { taskDeadlineMs: now + deadline })
          expect(mock.foreground.mock.lastCall?.[2]).toBe(expected)
        } finally { clock.mockRestore() }
      })
  for (const [name, execute] of shells) {
    it.each([0, -1, NaN, 50])(`${name} rejects tasks expired before or during preparation (%i ms)`, async remaining => {
      mock.foreground.mockClear()
      mock.spawn.mockClear()
      const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
      if (remaining > 0) mock.bins.mockImplementationOnce(async () => { clock.mockReturnValue(200); return [] })
      try {
        const result = await execute({ command: 'expired', run_in_background: true }, { taskDeadlineMs: 100 + remaining })
        expect(mock.foreground).not.toHaveBeenCalled()
        expect(mock.spawn).not.toHaveBeenCalled()
        expect(result.isError).toBe(true)
        expect(result.content[0]?.text).toMatch(/deadline/i)
      } finally { clock.mockRestore() }
    })
  }

  it('keeps reading new output after the window passes its cap and reports dropped output', async () => {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      pid: 7654322,
      unref: vi.fn(),
      kill: vi.fn(),
    })
    mock.spawn.mockReturnValue(proc)
    await bashExecute({ command: 'noisy', run_in_background: true }, { tabId: 'cap-tab' })
    const id = localBackgroundShellSnapshot('cap-tab').at(-1)!.id.slice(6)
    const read = async () => (await readBackgroundOutput({ bash_id: id }, { tabId: 'cap-tab' })).content[0]!.text
    const flush = () => new Promise((resolve) => setImmediate(resolve))

    // A two-byte character split between writes stays one character.
    const zh = Buffer.from('Ж', 'utf8')
    proc.stdout.write(zh.subarray(0, 1))
    proc.stdout.write(Buffer.concat([zh.subarray(1), Buffer.from('a'.repeat(60 * 1024))]))
    await flush()
    const first = await read()
    expect(first).toContain('Ж')
    expect(first).not.toContain('�')
    expect(first).not.toContain('dropped')

    // 150 K more characters: the first 60 K + 1 were read, the window keeps
    // 100 K, so 50 K of the new output fell out before this read.
    proc.stdout.write('b'.repeat(150 * 1024 - 8) + 'TAIL_ОК\n')
    await flush()
    const second = await read()
    expect(second).toContain('TAIL_ОК')
    expect(second).toMatch(/\[\d+ characters of stdout were dropped before this read/)
    proc.stdout.write('after-cap\n')
    await flush()
    const third = await read()
    expect(third).toContain('after-cap')
    expect(third).not.toContain('dropped')
    proc.emit('exit', 0)
  })

  it.each(shells)(
    '%s keeps legacy background execution, cursors and owner-scoped stop',
    async (_name, execute) => {
      const proc = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        pid: undefined,
        unref: vi.fn(),
        kill: vi.fn(),
      })
      // No real OS process: the synthetic PID only activates the legacy registry.
      Object.assign(proc, { pid: 7654321 })
      mock.spawn.mockReturnValue(proc)
      vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
        if (signal === 0) throw Object.assign(new Error('group exited'), { code: 'ESRCH' })
        return true
      })
      const result = await execute(
        { command: 'legacy', run_in_background: true },
        { tabId: 'tab', shellOwner: 'owner', cwd: '/session project' },
      )
      expect(result.content[0]?.text).toContain('BashOutput')
      expect(mock.spawn.mock.lastCall?.[2].cwd).toBe('/session project')
      proc.stdout.write('still unread')
      const entry = backgroundShellSnapshot('tab', 'owner').at(-1)!
      expect(entry.output).toBe('still unread')
      const owner = { tabId: 'tab', shellOwner: 'owner' }
      const args = { bash_id: entry.id.slice(6), ...owner }
      for (const other of [undefined, {}, { ...owner, tabId: 'different' }, { ...owner, shellOwner: 'previous' }]) {
        expect((await readBackgroundOutput(args, other)).isError).toBe(true)
        expect((await killBackgroundShell(args, other)).isError).toBe(true)
      }
      expect(backgroundShellSnapshot('other-tab', 'owner')).toEqual([])
      expect(backgroundShellSnapshot('tab', 'replacement-owner')).toEqual([])
      expect(localBackgroundShellSnapshot('tab').some((s) => s.id === entry.id)).toBe(true)
      expect(localBackgroundShellSnapshot('other-tab')).toEqual([])
      await stopBackgroundShellForOwner('tab', 'other-owner', entry.id)
      expect(process.kill).not.toHaveBeenCalled()
      expect((await readBackgroundOutput(args, owner)).content[0]?.text).toContain('still unread')
      expect((await readBackgroundOutput(args, owner)).content[0]?.text).toContain('no new output')
      const killer = new EventEmitter()
      if (process.platform === 'win32') mock.spawn.mockReturnValueOnce(killer)
      let completed = false
      const stop = stopBackgroundShellForOwner('tab', 'owner', entry.id).then(() => { completed = true })
      if (process.platform === 'win32') {
        await Promise.resolve()
        expect(mock.spawn).toHaveBeenCalledWith('taskkill', ['/pid', '7654321', '/T', '/F'], expect.anything())
        killer.emit('close', 0)
      } else expect(process.kill).toHaveBeenCalledWith(-7654321, 'SIGTERM')
      await new Promise(resolve => setImmediate(resolve))
      expect(completed).toBe(false)
      proc.emit('exit', 0)
      proc.stdout.end('tail')
      proc.stderr.end()
      await new Promise(resolve => setImmediate(resolve))
      expect(completed).toBe(false)
      proc.emit('close', 0)
      await stop
      const output = await readBackgroundOutput(args, owner)
      expect(output.content[0]?.text).toContain('Status: exited (stopped by request, code 0)')
      expect(output.content[0]?.text).toContain('tail')
      expect(output.content[0]?.text).not.toContain('descendant')
      vi.restoreAllMocks()
    },
  )
})

describe('background shell ids', () => {
  it('accepts only whole-number ids', async () => {
    for (const bash_id of ['7fc6f8ec-cb02-4157-a260-dd46360b64da', '1.5', 1.5, '', '-1']) {
      const r = await readBackgroundOutput({ bash_id })
      expect(r.content[0]!.text).toContain('bash_id is required')
    }
    expect((await readBackgroundOutput({ bash_id: ' 999999 ' })).content[0]!.text).toContain('No background shell with bash_id 999999')
  })

  it('never reads or stops a running shell for a task id that starts with its number', async () => {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      pid: 7654323,
      unref: vi.fn(),
      kill: vi.fn(),
    })
    mock.spawn.mockReturnValue(proc)
    const processKill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      await bashExecute({ command: 'server', run_in_background: true }, { tabId: 'id-tab' })
      const id = localBackgroundShellSnapshot('id-tab').at(-1)!.id.slice(6)
      const taskId = `${id}06b7b05-599e-4b6c-929d-69ff3066d3b8`
      for (const call of [killBackgroundShell, readBackgroundOutput]) {
        const r = await call({ bash_id: taskId })
        expect(r.content[0]!.text).toContain('pass the MCP task id')
      }
      expect(proc.kill).not.toHaveBeenCalled()
      expect(processKill).not.toHaveBeenCalled()
      expect((await readBackgroundOutput({ bash_id: id }, { tabId: 'id-tab' })).content[0]!.text).toContain('Status: running')
    } finally {
      processKill.mockRestore()
    }
  })
})
