import 'reflect-metadata'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { observeClaudePermission, permissionChangeBlocker } from './claude-permissions'
import { engineModeChangeBlocker } from './permission-modes'
import { SessionCliControl } from './session-cli-control'
import type { InputSurface, TerminalInputScreen } from './terminal-input-screen'
import type { PtySession } from './types'
import * as database from '../stats/database/lifecycle'

// A local command of the CLI (/mcp: a panel of its own, closed with Esc) is
// a line with no turn and no reply. Once the empty prompt is back, a mode
// change may restart the engine: the saved transcript's last turn is complete.
// The rule is one for every engine that restarts for a mode change.

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mode-local-command-'))
  vi.spyOn(database, 'getDataDir').mockReturnValue(dir)
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

function screen() {
  const listeners = new Set<(facts: InputSurface) => void>()
  const fake = {
    current: { kind: 'composer', revision: 0, panel: 0, returned: 0, draft: '', complete: true } as InputSurface,
    subscribe(listener: (facts: InputSurface) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const show = (kind: InputSurface['kind']) => {
    const was = fake.current
    fake.current = {
      ...was,
      kind,
      revision: was.revision + 1,
      panel: kind === 'panel' && was.kind !== 'panel' ? was.panel + 1 : was.panel,
      returned: kind === 'composer' && was.kind === 'panel' ? was.returned + 1 : was.returned,
    }
    for (const listener of listeners) listener(fake.current)
  }
  return { fake: fake as unknown as TerminalInputScreen, show }
}

function fixture(id = 'chat-one') {
  const file = path.join(dir, id + '.jsonl')
  const session = {
    id,
    tokenId: 'owner-one',
    cliConversationId: id,
    settingsDir: path.join(dir, id),
    state: 'running',
    lastActivityAt: new Date(0),
    childSessions: [],
    pendingElicitations: new Map(),
    jsonlWatcher: { getFilePath: () => file },
    pty: { write: vi.fn() },
    ws: { readyState: 1, bufferedAmount: 0, send: () => {} },
  } as unknown as PtySession
  const view = screen()
  const control = new SessionCliControl(session, undefined, undefined, { inputScreen: view.fake })
  const status = (value: string) => control.parser.feed('\x1b]7501;state=' + value + ':app=claude-code\x07')
  const reply = (timestamp = new Date().toISOString()) =>
    fs.writeFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        timestamp,
        message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] },
      }) + '\n',
    )
  observeClaudePermission(session, { permission_mode: 'default', session_id: id, hook_event_name: 'Stop' })
  return { session, control, status, reply, show: view.show }
}

describe('a mode change after a local command of the CLI', () => {
  it('is allowed once the panel closed back to the empty prompt, with no turn since', () => {
    const a = fixture()
    a.reply(new Date(Date.now() - 60_000).toISOString())
    a.status('idle')
    expect(permissionChangeBlocker(a.session)).toBeUndefined()
    a.control.rawInput('/mcp')
    a.control.rawInput('\r')
    expect(permissionChangeBlocker(a.session)).toContain('idle')
    a.show('panel')
    expect(permissionChangeBlocker(a.session)).toContain('idle')
    a.control.rawInput('\x1b')
    a.show('composer')
    expect(permissionChangeBlocker(a.session)).toBeUndefined()
  })

  it('still waits for the reply of a line that started a turn', () => {
    const a = fixture()
    a.reply(new Date(Date.now() - 60_000).toISOString())
    a.status('idle')
    a.control.rawInput('hello\r')
    a.status('working')
    expect(permissionChangeBlocker(a.session)).toContain('idle')
    a.status('done')
    expect(permissionChangeBlocker(a.session)).toContain('saved')
    a.reply()
    expect(permissionChangeBlocker(a.session)).toBeUndefined()
  })

  it('does not count a panel that closed before the line was written', () => {
    const a = fixture()
    a.reply()
    a.status('idle')
    a.show('panel')
    a.show('composer')
    a.control.rawInput('hello\r')
    expect(permissionChangeBlocker(a.session)).toContain('idle')
  })

  it('is refused mid-turn and applies the same rule to an engine with launch modes', () => {
    const a = fixture('launch-chat')
    a.session.permissionModes = ['default', 'plan']
    a.session.launchConfig = { permissionMode: 'default' }
    a.status('idle')
    expect(engineModeChangeBlocker(a.session, 'plan')).toBeUndefined()
    a.control.rawInput('/help\r')
    expect(engineModeChangeBlocker(a.session, 'plan')).toContain('idle')
    a.show('panel')
    a.show('composer')
    expect(engineModeChangeBlocker(a.session, 'plan')).toBeUndefined()
    a.control.rawInput('work\r')
    a.status('working')
    expect(engineModeChangeBlocker(a.session, 'plan')).toContain('idle')
  })
})
