import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localGrep, type LocalGrepOptions } from './local-grep'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-grep-budget-'))
const file = path.join(dir, 'large.txt')
const options: LocalGrepOptions = {
  pattern: 'needle', searchPath: file, outputMode: 'files_with_matches', globs: [],
  vcsDirectories: [], caseInsensitive: false, showLineNumbers: false, multiline: false, maxColumns: 100,
}

beforeEach(() => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, 'needle')
})

it.each(['(ne+)+d', '((ne+))+d', '(n|ne)+d', '(ne{1,2})+d'])('delegates repeated ambiguous groups before reading (%s)', pattern => {
  const read = vi.spyOn(fs, 'readSync')
  expect(localGrep({ ...options, pattern })).toBeNull()
  expect(read).not.toHaveBeenCalled()
})

it.each(['files_with_matches', 'content', 'count'] as const)('matches both UTF-16 byte orders for %s', outputMode => {
  // Exercise decoding even when the worker is descheduled beyond the fast
  // path's 6 ms Linux budget. The deadline case below uses the real clock.
  vi.spyOn(performance, 'now').mockReturnValue(100)
  const bytes = Buffer.from('\ufeffneedle', 'utf16le')
  for (const data of [bytes, Buffer.from(bytes).swap16()]) {
    fs.writeFileSync(file, data)
    const stdout = outputMode === 'count' ? '1' : outputMode === 'content' ? 'needle' : file
    expect(localGrep({ ...options, outputMode })?.stdout).toBe(stdout + '\n')
  }
})

it('delegates malformed UTF-16 instead of reporting a miss', () => {
  fs.writeFileSync(file, Buffer.from([255, 254, 65]))
  expect(localGrep(options)).toBeNull()
})

it('checks the deadline for an explicit file before reading', () => {
  const read = vi.spyOn(fs, 'readSync')
  expect(localGrep(options, { bytes: 6, entries: 10, deadline: 0 })).toBeNull()
  expect(read).not.toHaveBeenCalled()
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('hands an over-budget file to ripgrep before reading its contents', () => {
  const wholeFile = vi.spyOn(fs, 'readFileSync')
  const read = vi.spyOn(fs, 'readSync')
  expect(localGrep(options, { bytes: 5, entries: 10, deadline: Infinity })).toBeNull()
  expect(wholeFile).not.toHaveBeenCalledWith(file)
  expect(read).not.toHaveBeenCalled()
  expect(localGrep(options, { bytes: 6, entries: 10, deadline: Infinity })?.stdout).toBe(file + '\n')
})
