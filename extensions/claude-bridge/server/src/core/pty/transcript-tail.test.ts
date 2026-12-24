import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lastAssistantFieldFromJsonlTail, lastFieldFromJsonlTail } from './transcript-tail'

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-tail-'))
  file = path.join(dir, 'chat.jsonl')
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

const write = (...rows: unknown[]) => fs.writeFileSync(file, rows.map((row) => JSON.stringify(row) + '\n').join(''))
const filler = (bytes: number) => ({ type: 'user', message: { content: 'x'.repeat(bytes) } })
const mode = (value: string) => ({ type: 'user', permissionMode: value, timestamp: `at ${value}` })
const last = () =>
  lastFieldFromJsonlTail(file, 'permissionMode', (row) =>
    typeof row.permissionMode === 'string' ? row.permissionMode : null,
  )

describe('the latest value in the tail of a transcript', () => {
  it.each([0, 1, 60_000, 130_000, 400_000, 5_000_000])('is found with %i bytes after it', (bytes) => {
    write(mode('plan'), filler(300_000), mode('default'), filler(bytes))
    expect(last()).toEqual({ value: 'default', timestamp: 'at default' })
  })

  it('is found wherever the reads split its row', () => {
    for (let bytes = 128 * 1024 - 120; bytes < 128 * 1024 + 20; bytes++) {
      write(filler(10), mode('default'), filler(bytes))
      expect(last()?.value, String(bytes)).toBe('default')
    }
  })

  it('is found in a row longer than several reads', () => {
    write(mode('plan'), { ...mode('default'), message: { content: 'y'.repeat(3_000_000) } }, filler(10))
    expect(last()?.value).toBe('default')
  })

  it('is found in the first row and in a last row without its newline', () => {
    write(mode('plan'))
    expect(last()?.value).toBe('plan')
    fs.appendFileSync(file, JSON.stringify(mode('default')))
    expect(last()?.value).toBe('default')
    fs.appendFileSync(file, '\n{"permissionMode":"to')
    expect(last()?.value).toBe('default')
  })

  it('is not looked for before the last 8 MiB, nor in half a row there', () => {
    write(mode('plan'), filler(8 * 1024 * 1024))
    expect(last()).toBeNull()
    write({ type: 'user', message: { content: 'z'.repeat(8 * 1024 * 1024) }, permissionMode: 'plan' })
    expect(last()).toBeNull()
  })

  it('goes past rows that only mention the key', () => {
    write(
      { type: 'assistant', message: { model: 'claude-x' } },
      { type: 'user', toolUseResult: { model: 'other' } },
      { type: 'user', message: { content: '"model"' } },
    )
    expect(lastAssistantFieldFromJsonlTail(file, 'model', (row) => String(row.message?.model))?.value).toBe('claude-x')
  })

  it('reads only the end of a long log and parses only rows with the key', () => {
    write(...Array.from({ length: 200 }, () => filler(50_000)), mode('default'), filler(50_000))
    const read = vi.spyOn(fs, 'readSync')
    const parse = vi.spyOn(JSON, 'parse')
    expect(last()?.value).toBe('default')
    expect(read).toHaveBeenCalledTimes(1)
    expect(parse).toHaveBeenCalledTimes(1)
  })

  it('is absent without a transcript or with an empty one', () => {
    expect(last()).toBeNull()
    fs.writeFileSync(file, '')
    expect(last()).toBeNull()
  })
})
