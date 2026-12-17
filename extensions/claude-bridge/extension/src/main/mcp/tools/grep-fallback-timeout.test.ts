import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fallbackResult } from './grep-tool'
import { walkFallback } from '@kamin/bridge-host/main/mcp/tools/grep-fallback-walk'

// The no-ripgrep fallback must tell the model when its deadline cut the walk
// short, instead of returning a partial list or "No matches found." as if the
// search had completed (the class of bug Claude Code 2.1.317 fixed natively).
let dir = ''
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grep-fallback-'))
  for (const name of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(dir, name), 'needle\n')
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

const text = (r: { content: Array<{ text?: string }> }): string => r.content.map((c) => c.text ?? '').join('')

describe('grep fallback deadline', () => {
  it('completes within budget without a timeout notice', async () => {
    const walk = await walkFallback(/needle/g, dir, 'files_with_matches', 0, 60_000)
    expect(walk).toMatchObject({ timedOut: false })
    expect(walk.results).toHaveLength(3)
    const r = fallbackResult(walk.results, 0, 0, walk.timedOut, 60_000)
    expect(text(r)).not.toMatch(/^Error:/)
    expect(text(r)).not.toContain('timed out')
  })

  it('reports a timeout instead of "No matches found." when nothing was searched', async () => {
    const walk = await walkFallback(/needle/g, dir, 'files_with_matches', 0, -1)
    expect(walk).toEqual({ results: [], timedOut: true })
    const r = fallbackResult(walk.results, 0, 0, walk.timedOut, 540_000)
    expect(text(r)).toMatch(/^Error:/)
    expect(text(r)).toContain('timed out after 540s')
    expect(text(r)).not.toContain('No matches found.')
  })

  it.each([false, true])('marks results as partial when the deadline passes mid-walk (stream: %s)', async (stream) => {
    const deadline = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const regex = /needle/g
    const test = regex.test.bind(regex)
    vi.spyOn(regex, 'test').mockImplementationOnce(test).mockImplementation((line) => {
      deadline.abort()
      return test(line)
    })
    const walk = await walkFallback(regex, dir, 'files_with_matches', 0, 1_000, stream ? ['*.txt'] : [])
    expect(walk.timedOut).toBe(true)
    expect(walk.results).toHaveLength(1)
    const r = fallbackResult(walk.results, 0, 0, walk.timedOut, 1_000)
    expect(text(r)).not.toMatch(/^Error:/)
    expect(text(r)).toContain('partial results above')
  })

  it.each([false, true])('reports expiry during the last file read (single file %s)', async (singleFile) => {
    const only = fs.mkdtempSync(path.join(dir, 'only-'))
    const file = path.join(only, 'last.txt')
    fs.writeFileSync(file, 'needle')
    const handle = await fsp.open(file)
    const close = vi.spyOn(handle, 'close')
    const deadline = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    vi.spyOn(handle, 'read').mockImplementationOnce(async () => {
      deadline.abort()
      return { bytesRead: 0, buffer: Buffer.alloc(0) }
    })
    vi.spyOn(fsp, 'open').mockResolvedValueOnce(handle)
    const walk = await walkFallback(/needle/g, singleFile ? file : only, 'count', 0, 100, [], true, undefined, null, singleFile)
    expect(walk).toEqual({ results: [], timedOut: true })
    expect(close).toHaveBeenCalledOnce()
  })

  it('keeps a complete empty search as "No matches found."', () => {
    expect(text(fallbackResult([], 0, 0, false, 540_000))).toBe('No matches found.')
  })
})
