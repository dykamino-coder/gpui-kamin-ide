import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AntigravityTranscript } from './antigravity-transcript'
import { appendAntigravityTranscriptMarker } from './antigravity-projection-log'

let dir: string
let output: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cursor-'))
  output = path.join(dir, 'history')
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { force: true, recursive: true })
})

it('does not initialize a ledger when its cursor is temporarily unreadable', () => {
  const cursor = output + '.cursor'
  fs.writeFileSync(cursor, 'old')
  const fault = Object.assign(new Error('EIO'), { code: 'EIO' })
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
    throw fault
  })
  vi.spyOn(fs, 'existsSync').mockReturnValue(false)
  expect(() => new AntigravityTranscript(path.join(dir, 'input'), output, 'id', () => {})).toThrow('EIO')
  vi.restoreAllMocks()
  expect(fs.readFileSync(cursor, 'utf8')).toBe('old')
  expect(fs.existsSync(output)).toBe(false)
})

it('aborts a switch before appending if the projection size cannot be checked', () => {
  const cursor = output + '.cursor'
  fs.writeFileSync(output, 'old')
  fs.writeFileSync(cursor, JSON.stringify({ input: 0, output: 3, parent: null }))
  vi.spyOn(fs, 'statSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('EIO'), { code: 'EIO' })
  })
  expect(() => appendAntigravityTranscriptMarker(output, { uuid: 'marker' } as never)).toThrow('EIO')
  vi.restoreAllMocks()
  expect(fs.readFileSync(output, 'utf8')).toBe('old')
})

it('refuses a switch marker while native steps are not committed', () => {
  const cursor = output + '.cursor'
  fs.writeFileSync(output, 'oldtail')
  fs.writeFileSync(cursor, JSON.stringify({ input: 0, output: 3, parent: null }))
  fs.writeFileSync(cursor + '.pending', JSON.stringify({ input: 4, output: 7, parent: null, ledgerBefore: 0 }))
  expect(() => appendAntigravityTranscriptMarker(output, { uuid: 'marker' } as never)).toThrow('uncommitted')
  expect(fs.readFileSync(output, 'utf8')).toBe('oldtail')
})
