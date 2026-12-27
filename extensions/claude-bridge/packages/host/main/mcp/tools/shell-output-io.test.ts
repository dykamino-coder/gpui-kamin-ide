import fs from 'node:fs'
import { interceptOutput } from './shell-output.test-support'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { INLINE_BYTES, StreamCapture, sweepOutputDirectory } from './shell-output'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-output-io-')) })
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('sweeps stored output without blocking the host on file metadata', async () => {
  const name = path.join(dir, 'stored.txt')
  fs.writeFileSync(name, 'previous')
  const sync = vi.spyOn(fs, 'statSync')
  expect(await sweepOutputDirectory(dir, Date.now(), 0)).toBe(1)
  expect(sync).not.toHaveBeenCalledWith(name)
})

it('spills and closes a complete stream without synchronous writes', async () => {
  const bytes = Buffer.alloc(INLINE_BYTES + 1, 65)
  const capture = new StreamCapture('stdout', dir)
  const write = vi.spyOn(fs, 'writeSync')
  await capture.push(bytes)
  const result = await capture.finish()
  expect(write).not.toHaveBeenCalled()
  expect(result).toContain('Full output saved')
  expect(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]!)).equals(bytes)).toBe(true)
})

it('pauses a busy pipe and drains both streams in order before returning', async () => {
  const { spawn } = await import('node:child_process')
  const { runForegroundCommand } = await import('./shell-foreground')
  vi.spyOn(os, 'tmpdir').mockReturnValue(dir)
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  let writing!: () => void
  const entered = new Promise<void>(resolve => { writing = resolve })
  interceptOutput({ write: async (file, bytes) => {
    writing()
    await wait
    return (await file.write(bytes)).bytesWritten
  } })
  const script = "process.stdout.write('start' + 'x'.repeat(4 * 1024 * 1024) + 'end'); process.stderr.write('note')"
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const result = runForegroundCommand('', '', 20_000, [], process.env, undefined, undefined, dir, () => child)
  let paused: boolean
  try {
    await Promise.race([entered, result.then(() => { throw new Error('returned before saving') })])
    paused = child.stdout.isPaused()
  } finally {
    release()
  }
  const reply = await result
  expect(paused).toBe(true)
  expect(reply.exitCode).toBe(0)
  expect(reply.stderr).toBe('note')
  const saved = /Full output saved to (.+?); read it with Read/.exec(reply.content[0]!.text!)![1]!
  expect(fs.readFileSync(saved, 'utf8') === 'start' + 'x'.repeat(4 * 1024 * 1024) + 'end').toBe(true)
})

it('retries a short write without losing or repeating bytes', async () => {
  const c = new StreamCapture('stdout', dir)
  const data = Buffer.from('x'.repeat(INLINE_BYTES) + 'конец')
  let first = true
  const spy = interceptOutput({
    write: async (file, part) => {
      const bytes = first ? part.subarray(0, 17) : part
      first = false
      return (await file.write(bytes)).bytesWritten
    },
  })
  try {
    await c.push(data)
  } finally {
    spy.mockRestore()
  }
  expect(await c.finish()).toContain('Full output saved')
  expect(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]!)).equals(data)).toBe(true)
})

it('reports the saved prefix and a stalled write instead of claiming a complete file', async () => {
  const c = new StreamCapture('stdout', dir)
  const data = Buffer.alloc(INLINE_BYTES + 1, 65)
  const spy = interceptOutput({
    write: async (file, part) => part.length === data.length ? (await file.write(part)).bytesWritten : 0,
  })
  await c.push(data)
  let result: string
  try {
    c.push(Buffer.from('missing'))
    result = await c.finish()
  } finally {
    spy.mockRestore()
  }
  expect(result).toContain('missing')
  expect(result).toContain('write returned zero')
  expect(result.includes('Full output saved')).toBe(false)
  expect(result.includes('Saved ' + data.length + ' bytes')).toBe(true)
  expect(result).not.toContain('file stops at')
})

it('reports delayed I/O errors on close', async () => {
  const c = new StreamCapture('stdout', dir)
  const spy = interceptOutput({ close: () => { throw new Error('flush failed') } })
  await c.push(Buffer.alloc(INLINE_BYTES + 1, 65))
  try {
    expect((await c.finish()).endsWith('I/O error (flush failed).]')).toBe(true)
  } finally {
    spy.mockRestore()
  }
})
