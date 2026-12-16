import { testDirectorySync } from '../../../test-support/test-directory.mts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// A conversation whose manifest names an engine this server does not run is
// left out of the project session tools, and the server log says so.
const log = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('../logging', () => ({ warnLog: log.warn, debugLog: vi.fn(), infoLog: vi.fn(), errorLog: vi.fn() }))

import { resolveScope } from './scope'

let root = ''
beforeEach(() => {
  root = testDirectorySync(path.join(os.tmpdir(), 'scope-engine-'))
  log.warn.mockClear()
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

it('skips a conversation of an unknown engine with a log line', () => {
  const base = path.join(root, 'sessions')
  const chat = path.join(base, 'tid-a', 'chat-1')
  fs.mkdirSync(chat, { recursive: true })
  const segment = {
    nativeId: null,
    settingsDir: chat,
    model: null,
    startedAt: '2026-11-30T00:00:00Z',
    pump: { file: null, pos: 0 },
  }
  fs.writeFileSync(
    path.join(chat, 'conversation.json'),
    JSON.stringify({
      version: 1,
      id: '0b6f3f3e-1c1a-4c55-9e1b-7a1d2c3b4a59',
      dir: chat,
      createdAt: '2026-11-30T00:00:00Z',
      segments: [{ ...segment, engine: 'future-engine' }],
      active: 0,
    }),
  )
  const scope = resolveScope({
    tokenId: 'tid-a',
    cwd: '',
    settingsDir: '',
    selfIds: [],
    live: [],
    sessionsBase: base,
    projectsDir: path.join(root, 'projects'),
    archiveRoot: null,
    sanitizeDirName: (cwd) => cwd,
  })
  expect(scope.mixed.size).toBe(0)
  expect(log.warn).toHaveBeenCalledWith(
    'Project sessions: conversation skipped',
    expect.objectContaining({ error: expect.stringContaining('Unknown agent engine "future-engine"') }),
  )
})
