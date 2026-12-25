import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyBounded, copyBoundedSync } from './bounded-copy'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bounded-copy-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe.each([
  ['async', (s: string, t: string, o?: { limit?: number }) => copyBounded(s, t, o)],
  ['sync', async (s: string, t: string, o?: { limit?: number }) => copyBoundedSync(s, t, o)],
] as const)('%s', (_, copy) => {
  it('copies the whole file, across chunks, as a private file', async () => {
    const source = path.join(dir, 'a.jsonl')
    const bytes = Buffer.from(Array.from({ length: 3 * 1024 * 1024 + 7 }, (_, i) => i % 251))
    fs.writeFileSync(source, bytes)
    const target = path.join(dir, 'b.jsonl')
    expect(await copy(source, target)).toBe(bytes.length)
    expect(fs.readFileSync(target).equals(bytes)).toBe(true)
    if (process.platform !== 'win32') expect(fs.statSync(target).mode & 0o777).toBe(0o600)
  })

  it('stops at the end of a source shorter than the limit it was given', async () => {
    // A source that shrank after its size was taken: the copy ends, it does not wait.
    const source = path.join(dir, 'a.jsonl')
    fs.writeFileSync(source, 'kept\n')
    const target = path.join(dir, 'b.jsonl')
    expect(await copy(source, target, { limit: 64 * 1024 * 1024 })).toBe(5)
    expect(fs.readFileSync(target, 'utf8')).toBe('kept\n')
  })

  it('copies no more than the limit of a longer source', async () => {
    const source = path.join(dir, 'a.jsonl')
    fs.writeFileSync(source, 'first\nsecond\n')
    const target = path.join(dir, 'b.jsonl')
    expect(await copy(source, target, { limit: 6 })).toBe(6)
    expect(fs.readFileSync(target, 'utf8')).toBe('first\n')
  })

  it('replaces an existing target and fails with ENOENT for a missing source', async () => {
    const target = path.join(dir, 'b.jsonl')
    fs.writeFileSync(target, 'old content that is longer')
    const source = path.join(dir, 'a.jsonl')
    fs.writeFileSync(source, 'new')
    await copy(source, target)
    expect(fs.readFileSync(target, 'utf8')).toBe('new')
    await expect(copy(path.join(dir, 'missing.jsonl'), target)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
