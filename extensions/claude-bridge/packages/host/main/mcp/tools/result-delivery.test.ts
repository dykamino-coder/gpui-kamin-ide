import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFile } from './file-system'
import { fallbackResult, grepSearch, paginationNotice } from './grep-tool'
import {
  HEAD_BYTES,
  INLINE_BYTES,
  STALE_MS,
  StreamCapture,
  TAIL_BYTES,
  outputDirectory,
  sweepOutputDirectory,
} from './shell-output'
import { clearFileCache } from '../../utils/file-read-cache'

// INC-2026-0121: a result the model cannot use whole must say so and keep the
// rest reachable on this machine — never a silent cut, never a file the
// client-side Read cannot open.
let dir = ''
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'result-delivery-'))
  clearFileCache()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const text = (r: { content: Array<{ text?: string }> }): string => r.content.map((c) => c.text ?? '').join('')
const line = (i: number): string => `export const value${i} = 'текст' // ${'x'.repeat(60)}\n`

describe('Read size limits', () => {
  it('refuses a whole-file read above 256 KB with a hint, like native Read', async () => {
    const p = path.join(dir, 'big.ts')
    fs.writeFileSync(p, Array.from({ length: 4000 }, (_, i) => line(i)).join(''))
    const r = await readFile({ file_path: p })
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(
      /^Error: File content \(\d+(\.\d)?KB\) exceeds maximum allowed size \(256KB\)\. Use offset and limit parameters/,
    )
  })

  it('formats the size like native Read (281KB, 976.6KB, 5.6MB)', async () => {
    for (const [bytes, shown] of [
      [287_744, '281KB'],
      [1_000_000, '976.6KB'],
      [5_872_026, '5.6MB'],
    ] as const) {
      const p = path.join(dir, `size-${bytes}.txt`)
      fs.writeFileSync(p, 'a'.repeat(bytes))
      expect(text(await readFile({ file_path: p }))).toContain(
        `File content (${shown}) exceeds maximum allowed size (256KB)`,
      )
    }
  })

  it('still reads a range of the same file', async () => {
    const p = path.join(dir, 'big.ts')
    fs.writeFileSync(p, Array.from({ length: 4000 }, (_, i) => line(i)).join(''))
    const r = await readFile({ file_path: p, offset: 3000, limit: 2 })
    expect(r.isError).toBeFalsy()
    expect(text(r)).toContain('value2999')
    expect(text(r)).toContain('value3000')
  })

  it('refuses a range whose text exceeds 256 KB', async () => {
    const p = path.join(dir, 'wide.txt')
    fs.writeFileSync(p, Array.from({ length: 200 }, () => 'w'.repeat(1900) + '\n').join(''))
    const r = await readFile({ file_path: p, offset: 1, limit: 200 })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('Read fewer lines with a smaller limit')
  })
})

describe('shell output capture', () => {
  it('retries a short write without losing or repeating bytes', () => {
    const c = new StreamCapture('stdout', dir)
    const data = Buffer.from('x'.repeat(INLINE_BYTES) + 'конец')
    const write = fs.writeSync
    const spy = vi.spyOn(fs, 'writeSync').mockImplementationOnce((fd) => write(fd, data.subarray(0, 17)))
    try {
      c.push(data)
    } finally {
      spy.mockRestore()
    }
    expect(c.finish()).toContain('Full output saved')
    expect(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]!)).equals(data)).toBe(true)
  })

  it('reports the saved prefix and a stalled write instead of claiming a complete file', () => {
    const c = new StreamCapture('stdout', dir)
    const data = Buffer.alloc(INLINE_BYTES + 1, 65)
    c.push(data)
    const spy = vi.spyOn(fs, 'writeSync').mockReturnValueOnce(0)
    let result: string
    try {
      c.push(Buffer.from('missing'))
      result = c.finish()
    } finally {
      spy.mockRestore()
    }
    expect(result).toContain('missing')
    expect(result).toContain('write returned zero')
    expect(result.includes('Full output saved')).toBe(false)
    expect(result.includes('Saved ' + data.length + ' bytes')).toBe(true)
    expect(result).not.toContain('file stops at')
  })

  it('reports delayed I/O errors on close', () => {
    const c = new StreamCapture('stdout', dir)
    c.push(Buffer.alloc(INLINE_BYTES + 1, 65))
    const close = fs.closeSync
    const spy = vi.spyOn(fs, 'closeSync').mockImplementationOnce((fd) => {
      close(fd)
      throw new Error('flush failed')
    })
    try {
      expect(c.finish().endsWith('I/O error (flush failed).]')).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps the exact last bytes across wraps and an oversized chunk', () => {
    const c = new StreamCapture('stdout', dir)
    const start = Buffer.alloc(INLINE_BYTES + 1, 65)
    c.push(start)
    const data = Buffer.from('0123456789'.repeat(19000))
    c.push(data.subarray(0, 70000))
    for (let i = 70000; i < data.length; i += 119) c.push(data.subarray(i, i + 119))
    const result = c.finish()
    expect(result.split('\n[Output too large:')[0]!.slice(-TAIL_BYTES)).toBe(data.subarray(-TAIL_BYTES).toString())
  })

  it('returns small output unchanged and writes no file', () => {
    const out = path.join(dir, 'out')
    const c = new StreamCapture('stdout', out)
    c.push(Buffer.from('hello\n'))
    expect(c.finish()).toBe('hello\n')
    expect(fs.existsSync(out)).toBe(false)
  })

  it('keeps head and tail inline and the whole stream in a file on this machine', () => {
    const out = path.join(dir, 'out')
    const c = new StreamCapture('stdout', out)
    const lines = Array.from({ length: 200_000 }, (_, i) => `${i + 1}\n`).join('')
    const bytes = Buffer.from(lines)
    for (let i = 0; i < bytes.length; i += 65_536) c.push(bytes.subarray(i, i + 65_536))
    const result = c.finish()
    expect(result.startsWith('1\n2\n3\n')).toBe(true)
    expect(result).toContain('199999\n200000\n')
    const saved = /Full output saved to (.+?); read it with Read/.exec(result)![1]!
    expect(path.dirname(saved)).toBe(out)
    expect(fs.readFileSync(saved, 'utf8')).toBe(lines)
    expect(result.length).toBeLessThan(HEAD_BYTES + TAIL_BYTES + 1024)
  })

  it('saves the full output where the client-side Read opens it', async () => {
    const c = new StreamCapture('stdout')
    const lines = Array.from({ length: 200_000 }, (_, i) => `${i + 1}\n`).join('')
    c.push(Buffer.from(lines))
    const saved = /Full output saved to (.+?); read it with Read/.exec(c.finish())![1]!
    try {
      expect(path.dirname(saved)).toBe(outputDirectory())
      const r = await readFile({ file_path: saved, offset: 100_000, limit: 2 })
      expect(r.isError).toBeFalsy()
      expect(text(r)).toBe('100000\t100000\n100001\t100001')
    } finally {
      fs.rmSync(saved, { force: true })
    }
  })

  it('never sweeps the target of a redirected output directory', () => {
    const target = path.join(dir, 'target')
    const link = path.join(dir, 'redirect')
    fs.mkdirSync(target, { mode: 0o700 })
    const marker = path.join(target, 'stdout-keep.txt')
    fs.writeFileSync(marker, 'keep')
    fs.symlinkSync(target, link, 'junction')
    expect(sweepOutputDirectory(link, Date.now() + 2 * STALE_MS, 0)).toBe(0)
    expect(fs.readFileSync(marker, 'utf8')).toBe('keep')
  })

  it('removes saved outputs older than a day and keeps fresh ones', () => {
    const out = path.join(dir, 'out')
    fs.mkdirSync(out, { mode: 0o700 })
    const old = path.join(out, 'stdout-old.txt')
    const fresh = path.join(out, 'stdout-fresh.txt')
    fs.writeFileSync(old, 'old')
    fs.writeFileSync(fresh, 'fresh')
    const dayAgo = (Date.now() - STALE_MS - 60_000) / 1000
    fs.utimesSync(old, dayAgo, dayAgo)
    expect(sweepOutputDirectory(out)).toBe(1)
    expect(fs.existsSync(old)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
  })

  it('drops the oldest saved outputs once the directory exceeds its total cap', () => {
    const out = path.join(dir, 'out')
    fs.mkdirSync(out, { mode: 0o700 })
    const now = Date.now()
    for (let i = 0; i < 4; i++) {
      const file = path.join(out, `stdout-${i}.txt`)
      fs.writeFileSync(file, 'x'.repeat(1000))
      const t = (now - (4 - i) * 60_000) / 1000
      fs.utimesSync(file, t, t)
    }
    expect(sweepOutputDirectory(out, now, 2500)).toBe(2)
    expect(fs.readdirSync(out).sort()).toEqual(['stdout-2.txt', 'stdout-3.txt'])
  })

  it('never removes the file a running command is still writing', () => {
    const out = path.join(dir, 'out')
    const c = new StreamCapture('stdout', out)
    c.push(Buffer.alloc(INLINE_BYTES + 1, 0x61))
    const [live] = fs.readdirSync(out)
    expect(sweepOutputDirectory(out, Date.now() + 2 * STALE_MS, 0)).toBe(0)
    expect(fs.existsSync(path.join(out, live!))).toBe(true)
    c.finish()
    expect(sweepOutputDirectory(out, Date.now() + 2 * STALE_MS, 0)).toBe(1)
  })

  it('never splits a UTF-8 character at the head or tail boundary', () => {
    const c = new StreamCapture('stdout', path.join(dir, 'out'))
    c.push(Buffer.from('ж'.repeat(INLINE_BYTES)))
    const result = c.finish()
    expect(result).not.toContain('�')
  })
})

describe('Grep head_limit marker', () => {
  describe('matching files ordered by modification time', () => {
    let files: string[]
    beforeEach(() => {
      const dependency = path.join(dir, 'app', 'node_modules', 'dep')
      fs.mkdirSync(dependency, { recursive: true })
      fs.writeFileSync(path.join(dependency, 'ignored.txt'), 'SYNTHETIC_SEARCH_MARKER')
      files = Array.from({ length: 22 }, (_, i) => {
        const file = path.join(dir, 'app', `source-${i}.txt`)
        fs.writeFileSync(file, 'SYNTHETIC_SEARCH_MARKER')
        fs.utimesSync(file, 1700000000 + i, 1700000000 + i)
        return file
      })
    })
    it('returns the newest matching files across projects and excludes node_modules', async () => {
      const result = text(
        await grepSearch({
          pattern: 'SYNTHETIC_SEARCH_MARKER',
          path: dir,
          glob: '!**/node_modules/**',
          output_mode: 'files_with_matches',
          head_limit: 20,
        }),
      )
      expect(result.split('\n').slice(1, 21)).toEqual(files.reverse().slice(0, 20))
      expect(result).toContain('pagination = limit: 20')
    })
  })

  it('marks a cut result like native Grep and leaves an exact fit unmarked', () => {
    expect(paginationNotice(51, 0, 50)).toBe('\n\n[Showing results with pagination = limit: 50]')
    expect(paginationNotice(50, 0, 50)).toBe('')
    expect(paginationNotice(100, 10, 20)).toBe('\n\n[Showing results with pagination = limit: 20, offset: 10]')
    expect(paginationNotice(100, 0, 0)).toBe('')
  })

  it('marks a head_limit cut of a real search (ripgrep or the fallback, whichever this host has)', async () => {
    fs.writeFileSync(path.join(dir, 'm.txt'), 'hit 1\nhit 2\nhit 3\n')
    const content = await grepSearch({
      pattern: 'hit',
      path: dir,
      output_mode: 'content',
      head_limit: 2,
    })
    expect(text(content)).toMatch(/hit 2\n\n\[Showing results with pagination = limit: 2\]/)
    const exact = await grepSearch({
      pattern: 'hit',
      path: dir,
      output_mode: 'content',
      head_limit: 3,
    })
    expect(text(exact)).not.toContain('pagination')
    const offset = await grepSearch({
      pattern: 'hit',
      path: dir,
      output_mode: 'content',
      head_limit: 1,
      offset: 1,
    })
    expect(text(offset)).toContain('[Showing results with pagination = limit: 1, offset: 1]')
  })

  it('marks the fallback result too', () => {
    const r = fallbackResult(['a', 'b', 'c'], 0, 2, false, 1000)
    expect(text(r)).toBe('a\nb\n\n[Showing results with pagination = limit: 2]')
  })
})
