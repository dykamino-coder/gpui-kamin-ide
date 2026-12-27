import fs from 'node:fs'
import { interceptOutput } from './shell-output.test-support'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FILE_CAP_BYTES, HEAD_BYTES, INLINE_BYTES, StreamCapture, TAIL_BYTES } from './shell-output'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-fragments-')) })
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('keeps fragmented inline output independent of the source buffer', async () => {
  const c = new StreamCapture('stdout', dir)
  const byte = Buffer.alloc(1)
  for (let i = 0; i < INLINE_BYTES; i++) {
    byte[0] = 65 + i % 2
    c.push(byte)
  }
  expect(await c.finish() === 'AB'.repeat(INLINE_BYTES / 2)).toBe(true)
  expect(fs.readdirSync(dir)).toEqual([])
})

it('batches small writes across wraps, large blocks and the final partial batch', async () => {
  const c = new StreamCapture('stdout', dir)
  let writes = 0
  const write = interceptOutput({
    write: async (file, part) => {
      writes++
      return (await file.write(part)).bytesWritten
    },
  })
  const input = Buffer.from('0123456789'.repeat(65000))
  let at = 0
  const send = (size: number) => {
    c.push(input.subarray(at, at + size))
    at += size
  }
  send(INLINE_BYTES - 1)
  send(2)
  for (let i = 0; i < 3000; i++) send(83)
  send(TAIL_BYTES)
  send(1)
  send(2 * TAIL_BYTES)
  while (at < input.length) send(127)
  const result = await c.finish()
  write.mockRestore()
  expect(result.startsWith(input.subarray(0, HEAD_BYTES).toString())).toBe(true)
  expect(result.split('\n[Output too large:')[0]!.endsWith(input.subarray(-TAIL_BYTES).toString())).toBe(true)
  const saved = path.join(dir, fs.readdirSync(dir)[0]!)
  expect(fs.readFileSync(saved).equals(input)).toBe(true)
  expect(writes).toBeLessThan(50)
})

it('caps a pending write at the remaining file budget and still shows the true tail', async () => {
  const c = new StreamCapture('stdout', dir)
  const block = Buffer.alloc(1024 * 1024, 65)
  let saved = 0
  // Exercise the real cap without writing a quarter gigabyte in the test.
  const spy = interceptOutput({
    write: (_file, bytes) => {
      saved += bytes.length
      return bytes.length
    },
  })
  for (let i = block.length; i < FILE_CAP_BYTES; i += block.length) await c.push(block)
  c.push(block.subarray(0, block.length - 7))
  c.push(Buffer.from('1234567after-limit'))
  const text = await c.finish()
  spy.mockRestore()
  expect(saved).toBe(FILE_CAP_BYTES)
  expect(text).toContain('after-limit')
  expect(text).toContain('file stops at')
  expect(text).not.toContain('Full output saved')
})
