import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ANTIGRAVITY_DIAGNOSTIC_FILE, appendAntigravityDiagnostic } from './antigravity-diagnostic'

let dir: string | null = null
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = null
})

it('appends one JSON line per diagnostic', () => {
  dir = testDirectorySync(path.join(os.tmpdir(), 'agy-diagnostic-'))
  expect(appendAntigravityDiagnostic(dir, 'first')).toBe(true)
  expect(appendAntigravityDiagnostic(dir, 'second', { shape: 'a:string' })).toBe(true)
  const lines = fs
    .readFileSync(path.join(dir, ANTIGRAVITY_DIAGNOSTIC_FILE), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, string>)
  expect(lines.map(({ reason, shape }) => ({ reason, shape }))).toEqual([
    { reason: 'first', shape: undefined },
    { reason: 'second', shape: 'a:string' },
  ])
})

it('reports a journal it cannot write instead of throwing', () => {
  dir = testDirectorySync(path.join(os.tmpdir(), 'agy-diagnostic-'))
  // The session folder is gone, or its path is a file.
  expect(appendAntigravityDiagnostic(path.join(dir, 'removed'), 'late')).toBe(false)
  const file = path.join(dir, 'not-a-folder')
  fs.writeFileSync(file, '')
  expect(appendAntigravityDiagnostic(file, 'late')).toBe(false)
})
