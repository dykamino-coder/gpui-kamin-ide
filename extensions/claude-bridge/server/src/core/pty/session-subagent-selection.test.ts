import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import type { JsonlWatcher } from './jsonl-watcher'
import { partsOf } from './jsonl-watcher.test-support'

// A chat restored after a restart shows its history before its session runs,
// and its Agents reader may open a subagent then. The session keeps that
// selection, so the watcher it starts later streams that subagent's file
// (jsonl-watcher-paged / -subagent-call tests cover the streaming itself).

const dirs: string[] = []
const sessions: PtySession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.jsonlWatcher?.stop()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function session(subagentSelection?: string): PtySession {
  const ws = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0, send: vi.fn() })
  const s = {
    id: 's1',
    engine: 'claude',
    pty: { cols: 80, rows: 24, kill: vi.fn(), resize: vi.fn(), write: vi.fn() },
    ws,
    userName: 'tester',
    tokenId: 'tok-1',
    settingsDir: '',
    cwd: '/work',
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    sessionTitle: null,
    isRestarting: false,
    outputBuffer: [],
    outputBufferBytes: 0,
    cliConversationId: null,
    pendingElicitations: new Map(),
    subagentSelection,
  } as unknown as PtySession
  sessions.push(s)
  return s
}

function attach(s: PtySession): string | null {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-selection-'))
  dirs.push(dir)
  const file = path.join(dir, 'conv.jsonl')
  fs.writeFileSync(
    file,
    `${JSON.stringify({ type: 'user', uuid: 'main', message: { role: 'user', content: 'hi' } })}\n`,
  )
  attachSessionJsonlWatcher(s, { cwd: '/work', history: { mode: 'paged' } }, 0, {
    recordCompactLink: vi.fn(),
    fixedTranscript: file,
  })
  return partsOf(s.jsonlWatcher as JsonlWatcher).subagents.selected
}

it('the watcher a session starts streams the subagent its reader selected before', () => {
  expect(attach(session('a095ec804956abf0c'))).toBe('agent-a095ec804956abf0c')
})

it('a session whose reader selected nothing streams no subagent', () => {
  expect(attach(session())).toBeNull()
})
