// Spawn only synthetic Node programs. Never load a user shell or profile.
import fs from 'node:fs'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { runForegroundCommand } from './shell-foreground'

// A tree kill is slow on Windows: `taskkill /T` took 2.1-2.5 s for a Git Bash
// command on the development machine, longer than the settlement ceiling.
// Delay it here the same way so the ordering is the one real hosts see.
vi.mock('node:child_process', async (load) => {
  const real = await load<typeof import('node:child_process')>()
  const spawn = ((command: string, args: readonly string[], options: object) => {
    if (command !== 'taskkill') return real.spawn(command, args, options)
    const slow = new EventEmitter()
    setTimeout(() => {
      const killer = real.spawn(command, args, options)
      killer.on('error', (error) => slow.emit('error', error))
      killer.on('exit', (code, signal) => slow.emit('exit', code, signal))
    }, 2000)
    return slow
  }) as typeof real.spawn
  return { ...real, spawn }
})

describe('foreground shell local process acceptance', () => {
  it('settles a timed-out process tree without loading a user shell', async () => {
    const program = `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], {
        stdio: ['ignore', process.stdout, process.stderr], windowsHide: true
      });
      console.log('synthetic-descendant=' + child.pid);
      child.unref();
      ${process.platform === 'win32' ? 'setTimeout(() => {}, 15000);' : ''}
    `
    const start = Date.now()
    const result = await runForegroundCommand(program, process.execPath, 300, ['-e'], {})
    const text = result.content.map(item => item.text).join('')
    const ownPid = Number(/synthetic-descendant=(\d+)/.exec(text)?.[1])
    // This PID comes only from the test program we just launched.
    try {
      expect(ownPid).toBeGreaterThan(0)
      expect(text).toContain('timed out')
      expect(Date.now() - start).toBeLessThan(4000)
    } finally {
      if (ownPid > 0) { try { process.kill(ownPid, 'SIGKILL') } catch { /* tree termination already succeeded */ } }
    }
  }, 6000)

  it.each(['cancel', 'timeout'] as const)('%s ends every process the command started, on every platform', async (how) => {
    const program = `
      const { spawn } = require('node:child_process');
      // Like the children of Git Bash (MSYS) on Windows, this one does not end
      // with its parent: Node would otherwise end it through its own job object.
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
        stdio: ['ignore', process.stdout, process.stderr], windowsHide: true,
        detached: process.platform === 'win32'
      });
      console.log('synthetic-descendant=' + child.pid);
      setTimeout(() => {}, 30000);
    `
    const controller = new AbortController()
    let seen = ''
    const descendant = new Promise<number>((resolve) => {
      const done = (chunk: string) => {
        seen += chunk
        const pid = Number(/synthetic-descendant=(\d+)/.exec(seen)?.[1])
        if (pid > 0) resolve(pid)
      }
      void runForegroundCommand(program, process.execPath, how === 'timeout' ? 1500 : 30000, ['-e'], {},
        controller.signal, done).then(result => { expect(result.isError).toBe(true) })
    })
    const pid = await descendant
    if (how === 'cancel') controller.abort()
    const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
    try {
      // The tree kill may be slow (taskkill takes seconds on Windows); its
      // result must still be that nothing of the command keeps running.
      for (let i = 0; i < 300 && alive(); i++) await new Promise(resolve => setTimeout(resolve, 25))
      expect(alive()).toBe(false)
    } finally {
      if (alive()) process.kill(pid, 'SIGKILL')
    }
  }, 15000)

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
