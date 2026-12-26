import fsp from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import { makeLayout } from './fixtures.test-support'
import { indexStats, lineIndex, resetLineIndexForTests } from './line-index'
import { CHUNK_BYTES, readLines } from './line-reader'

it.each([false, true])('stops an abandoned index scan unless a second reader joined (%s)', async (joined) => {
  resetLineIndexForTests()
  const layout = makeLayout()
  const file = path.join(layout.root, 'large.jsonl')
  const fh = await fsp.open(file, 'w+')
  try {
    await fh.writeFile('a'.repeat(2 * 1024 * 1024) + '\n')
    const snapshot = await fh.stat()
    const task = new AbortController()
    const pause = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const source = {
      stat: async () => snapshot,
      async read(buf: Buffer, offset: number, length: number, pos: number) {
        pause.resolve()
        await resume.promise
        return fh.read(buf, offset, length, pos)
      },
    } as fsp.FileHandle
    const first = lineIndex(file, source, task.signal)
    await pause.promise
    const second = joined ? lineIndex(file, source) : undefined
    task.abort(new Error('cancelled'))
    resume.resolve()
    await expect(first).rejects.toThrow(/cancelled/)
    if (second) {
      expect((await second).lines).toBe(1)
      expect(indexStats.builds).toBe(1)
    } else {
      expect(indexStats.bytesScanned).toBeLessThan(snapshot.size)
      expect((await lineIndex(file, fh)).lines).toBe(1)
      expect(indexStats.builds).toBe(2)
    }
  } finally {
    await fh.close()
    await fsp.rm(layout.root, { recursive: true, force: true })
  }
})

it('lets cancellation run when tiny rows follow a large record', async () => {
  const task = new AbortController()
  const mib = 1024 * 1024
  const source = {
    async read(buf: Buffer, _offset: number, length: number, pos: number) {
      if (pos >= 2 * mib) return { bytesRead: 0 }
      buf.fill(pos < mib ? 65 : 10)
      return { bytesRead: length }
    },
  } as fsp.FileHandle
  const scan = async () => {
    let rows = 0
    for await (const row of readLines(source, 0, 0, undefined, task.signal)) {
      if (!row.index) setImmediate(() => task.abort(new Error('cancelled')))
      if (++rows > 8192) throw new Error('event loop starved')
    }
  }
  await expect(scan()).rejects.toThrow('cancelled')
})

it('stops mid-row before fetching another chunk', async () => {
  const task = new AbortController()
  let reads = 0
  const source = {
    async read(buf: Buffer) {
      reads++
      task.abort(new Error('cancelled'))
      buf.fill(65)
      return { bytesRead: reads === 1 ? CHUNK_BYTES : 0 }
    },
  } as fsp.FileHandle
  await expect(readLines(source, 0, 0, undefined, task.signal).next()).rejects.toThrow('cancelled')
  expect(reads).toBe(1)
})
