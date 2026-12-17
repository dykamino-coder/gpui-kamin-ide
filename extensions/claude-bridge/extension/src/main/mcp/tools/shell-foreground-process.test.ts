// Spawn only synthetic Node programs. Never load a user shell or profile.
import fs from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { runForegroundCommand } from '@kamin/bridge-host/main/mcp/tools/shell-foreground'
import { REGISTER_CHILD, treeEnv } from './tree-kill.test-double'

// A tree kill is slow on Windows: `taskkill /T` took 2.1-2.5 s for a Git Bash
// command on the development machine, longer than the settlement ceiling. The
// double answers after the same delay so the ordering is the one real hosts
// see, without depending on how fast this host's WMI is.
vi.mock('node:child_process', async (load) => {
  const real = await load<typeof import('node:child_process')>()
  const { withTreeKillDouble } = await import('./tree-kill.test-double')
  const spawn = withTreeKillDouble(real, 2000)
  return { ...real, default: { ...real, spawn }, spawn }
})

describe('foreground shell local process acceptance', () => {
  for (const { how, deadline, budget } of [
    { how: 'timeout', deadline: 300, budget: 6000 },
    { how: 'timeout', deadline: 1500, budget: 15000 },
    { how: 'cancel', deadline: 30000, budget: 15000 },
  ] as const) it(`${how} (${deadline} ms) settles and ends every process the command started`, async () => {
    // Only the parent's timers are virtual. The synthetic processes and their
    // output are real; readiness must precede expiration of the deadline.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const controller = new AbortController()
    let resolveDescendant!: (pid: number) => void
    let rejectDescendant!: (error: Error) => void
    const descendant = new Promise<number>((resolve, reject) => {
      resolveDescendant = resolve
      rejectDescendant = reject
    })
    let seen = '', pid = 0
    const program = `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
        stdio: ['ignore', process.stdout, process.stderr], windowsHide: true,
        detached: process.platform === 'win32'
      });
      ${REGISTER_CHILD}
      console.log('synthetic-descendant=' + child.pid);
      setTimeout(() => {}, 30000);
    `
    const result = runForegroundCommand(program, process.execPath, deadline, ['-e'], treeEnv(),
      controller.signal, chunk => {
        seen += chunk
        const value = Number(/synthetic-descendant=(\d+)/.exec(seen)?.[1])
        if (value > 0) resolveDescendant(value)
      })
    void result.then(() => rejectDescendant(new Error('Command ended before publishing its descendant')))
    const alive = () => {
      try {
        process.kill(pid, 0)
        if (process.platform === 'linux') {
          const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
          if (stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z')) return false
        }
        return true
      } catch { return false }
    }
    try {
      pid = await descendant
      if (how === 'cancel') controller.abort()
      else await vi.advanceTimersByTimeAsync(deadline)
      await vi.advanceTimersByTimeAsync(1000)
      const settled = await result
      expect(settled.isError).toBe(true)
      expect(settled.content.map(item => item.text).join('')).toContain(how === 'cancel' ? 'cancelled' : 'timed out')
      // Settlement precedes the delayed Windows tree killer. Release it, then
      // observe actual process exit rather than elapsed wall time.
      await vi.advanceTimersByTimeAsync(2000)
      while (alive()) await setImmediate()
    } finally {
      controller.abort()
      await vi.advanceTimersByTimeAsync(3000)
      vi.useRealTimers()
      if (pid > 0 && alive()) process.kill(pid, 'SIGKILL')
    }
  }, budget)

  it('streams a character split between chunks intact on both streams', async () => {
    const program = `
      const zh = Buffer.from('Ж', 'utf8');
      process.stdout.write(zh.subarray(0, 1));
      process.stderr.write(zh.subarray(0, 1));
      setTimeout(() => { process.stdout.write(zh.subarray(1)); process.stderr.write(zh.subarray(1)); }, 50);
    `
    const streamed: string[] = []
    const result = await runForegroundCommand(program, process.execPath, 5000, ['-e'], {}, undefined, (s) => streamed.push(s))
    expect(streamed.join('')).toBe('ЖЖ')
    expect(result.content[0]!.text).toContain('Ж')
  })

  it('drains a large output while retaining bounded stdout and stderr', async () => {
    const program = `process.stdout.write('x'.repeat(2 * 1024 * 1024)); process.stderr.write('y'.repeat(2 * 1024 * 1024));`
    const result = await runForegroundCommand(program, process.execPath, 3000, ['-e'], {})
    const text = result.content.map(item => item.text).join('')
    expect(Buffer.byteLength(text)).toBeLessThan(206 * 1024)
    // INC-2026-0121: both streams stay whole in files on this machine.
    const saved = [...text.matchAll(/Full output saved to (.+?); read it/g)].map((m) => m[1]!)
    expect(saved).toHaveLength(2)
    expect(saved.map((file) => fs.statSync(file).size)).toEqual([2 * 1024 * 1024, 2 * 1024 * 1024])
    for (const file of saved) fs.rmSync(file)
    expect(text).not.toContain('timed out')
  })
})
