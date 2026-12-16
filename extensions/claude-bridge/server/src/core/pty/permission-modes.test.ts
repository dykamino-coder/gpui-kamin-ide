import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as database from '../stats/database/lifecycle'
import { observeEngineMode } from './permission-modes'
import { restoredClaudeMode, restoredEngineMode } from './permission-selections'
import type { PtySession } from '../types/pty'

let directory: string
beforeEach(() => {
  directory = testDirectorySync(path.join(os.tmpdir(), 'engine-mode-'))
  vi.spyOn(database, 'getDataDir').mockReturnValue(directory)
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(directory, { recursive: true, force: true })
})

describe('observed driver permission modes', () => {
  it.each(['acceptEdits', 'auto', 'plan'])('uses the actual %s mode for policy, display and cold resume', (mode) => {
    const frames: any[] = []
    const modes = ['default', 'acceptEdits', 'auto', 'plan']
    const session = {
      id: 'bridge-session',
      state: 'running',
      tokenId: 'owner',
      cliConversationId: 'native-chat',
      settingsDir: directory,
      permissionModes: modes,
      launchConfig: { permissionMode: 'default' },
      ws: { readyState: 1, bufferedAmount: 0, send: (value: string) => frames.push(JSON.parse(value)) },
    } as unknown as PtySession
    observeEngineMode(session, mode)
    expect(session.launchConfig?.permissionMode).toBe(mode)
    expect(frames).toEqual([
      expect.objectContaining({ type: 'session:claude-permissions', selected: mode, available: modes }),
    ])
    expect(restoredEngineMode('owner', 'native-chat', directory, (id) => id, modes)).toBe(mode)
    observeEngineMode(session, mode)
    observeEngineMode(session, 'unsupported')
    expect(frames).toHaveLength(1)
    if (mode === 'auto')
      expect(() => restoredClaudeMode('owner', 'native-chat', directory, (id) => id)).toThrow('unreadable')
  })

  it.each([
    { state: 'exiting' },
    { state: 'exited' },
    { state: 'running', hibernating: true },
    { state: 'running', isRestarting: true },
    { state: 'running', teardown: {} },
  ])('ignores a retiring process report: %j', (lifecycle) => {
    const send = vi.fn()
    const session = {
      id: 'retiring-session',
      tokenId: 'owner',
      cliConversationId: 'native-chat',
      settingsDir: directory,
      permissionModes: ['default', 'plan'],
      launchConfig: { permissionMode: 'plan' },
      ws: { readyState: 1, bufferedAmount: 0, send },
      ...lifecycle,
    } as unknown as PtySession
    observeEngineMode(session, 'default')
    expect(session.launchConfig?.permissionMode).toBe('plan')
    expect(send).not.toHaveBeenCalled()
    expect(restoredEngineMode('owner', 'native-chat', directory, (id) => id, ['default', 'plan'])).toBeUndefined()
  })
})
