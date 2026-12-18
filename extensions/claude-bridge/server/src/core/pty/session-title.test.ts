import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { computeProjectSlug, slugDirOf } from '../conversation/native-paths'
import { publishSessionTitle, resendSessionTitle } from './session-io'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { carrySessionTitle, parseOscSessionTitle } from './session-title'
import { UnifiedLog } from '../conversation/unified-log'
import { SegmentPump } from '../conversation/segment-pump'
import { CodexEventNormalizer } from '../codex/normalize'
import { CodexTranscriptProjector } from '../codex/transcript'
import { AntigravityTranscript } from './antigravity-transcript'
import { reattachSession } from './session-core'
import { FrameSocket as FakeSocket } from './testing/frame-socket'

const dirs: string[] = []
function tempDir(prefix: string): string {
  const dir = testDirectorySync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function makeSession(
  overrides: Partial<PtySession> = {},
  ws = new FakeSocket(),
): { session: PtySession; ws: FakeSocket } {
  const session = {
    id: overrides.id ?? 's1',
    engine: overrides.engine ?? 'claude',
    pty: { cols: 80, rows: 24, kill: vi.fn(), resize: vi.fn(), write: vi.fn() },
    ws,
    userName: 'tester',
    tokenId: 'tok-1',
    settingsDir: overrides.settingsDir ?? '',
    cwd: overrides.cwd ?? '/work',
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    sessionTitle: null,
    isRestarting: false,
    outputBuffer: [],
    outputBufferBytes: 0,
    cliConversationId: null,
    pendingElicitations: new Map(),
    ...overrides,
  } as unknown as PtySession
  return { session, ws }
}

const titleFrames = (ws: FakeSocket) => ws.frames.filter((m) => m.type === 'session:title').map((m) => m.title)

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('session title authority and precedence', () => {
  it('names a fresh Claude chat when its native file appears after the paged watcher starts', async () => {
    const settingsDir = tempDir('fresh-claude-title-')
    const slugDir = slugDirOf(settingsDir)
    dirs.push(slugDir)
    fs.mkdirSync(slugDir, { recursive: true })
    const { session, ws } = makeSession({ settingsDir })
    attachSessionJsonlWatcher(session, { cwd: '/work', history: { mode: 'paged' } }, Date.now() - 1000, {
      recordCompactLink: vi.fn(),
      engine: 'claude',
    })
    try {
      const file = path.join(slugDir, 'fresh-title.jsonl')
      fs.writeFileSync(
        file,
        JSON.stringify({
          type: 'user',
          uuid: 'fresh-u1',
          sessionId: 'fresh-title',
          isSidechain: false,
          message: { role: 'user', content: 'First Claude request' },
        }) + '\n',
      )
      await ws.waitForFrame((m) => m.type === 'session:title' && m.title === 'First Claude request')
      fs.appendFileSync(file, JSON.stringify({ type: 'ai-title', aiTitle: 'Claude engine title' }) + '\n')
      await ws.waitForFrame((m) => m.type === 'session:title' && m.title === 'Claude engine title')
      expect(session.sessionTitle).toBe('Claude engine title')
    } finally {
      session.jsonlWatcher?.stop()
    }
  })

  it('parses Unicode/Cyrillic OSC titles and filters default Claude Code status titles', () => {
    expect(parseOscSessionTitle('✳ список-инструментов-и-сообщения')).toBe('список-инструментов-и-сообщения')
    expect(parseOscSessionTitle('⠂ Fix login bug')).toBe('Fix login bug')
    expect(parseOscSessionTitle('✳ Claude Code')).toBeNull()
    expect(parseOscSessionTitle('⠂ Claude Code')).toBeNull()
    expect(parseOscSessionTitle('✳   ')).toBeNull()
  })

  it('enforces precedence: custom > ai > osc > fallback', () => {
    const { session, ws } = makeSession()
    publishSessionTitle(session, 'Derived Fallback', 'fallback')
    expect(session.sessionTitle).toBe('Derived Fallback')

    publishSessionTitle(session, 'OSC Draft', 'osc')
    expect(session.sessionTitle).toBe('OSC Draft')

    publishSessionTitle(session, 'AI Summary', 'ai')
    expect(session.sessionTitle).toBe('AI Summary')

    // Fallback and OSC cannot overwrite AI title.
    publishSessionTitle(session, 'Late Fallback', 'fallback')
    publishSessionTitle(session, 'OSC Later', 'osc')
    expect(session.sessionTitle).toBe('AI Summary')

    // Explicit /rename overwrites AI title.
    publishSessionTitle(session, 'список-инструментов-и-сообщения', 'custom')
    expect(session.sessionTitle).toBe('список-инструментов-и-сообщения')

    // Neither AI nor OSC can overwrite custom-title.
    publishSessionTitle(session, 'Late AI Title', 'ai')
    publishSessionTitle(session, 'Late OSC Title', 'osc')
    expect(session.sessionTitle).toBe('список-инструментов-и-сообщения')

    // A newer explicit /rename updates custom-title.
    publishSessionTitle(session, 'новое-название', 'custom')
    expect(session.sessionTitle).toBe('новое-название')
    expect(titleFrames(ws)).toEqual([
      'Derived Fallback',
      'OSC Draft',
      'AI Summary',
      'список-инструментов-и-сообщения',
      'новое-название',
    ])
  })

  it('publishes custom-title from live native Claude JSONL and restores it on restart', async () => {
    const settingsDir = tempDir('claude-title-')
    const slugDir = path.join(settingsDir, 'projects', computeProjectSlug(settingsDir))
    fs.mkdirSync(slugDir, { recursive: true })
    const file = path.join(slugDir, 'conv-1.jsonl')
    fs.writeFileSync(
      file,
      [
        JSON.stringify({ type: 'user', uuid: 'u1', sessionId: 'conv-1', message: { role: 'user', content: 'hi' } }),
        JSON.stringify({ type: 'ai-title', aiTitle: 'Initial AI Title', sessionId: 'conv-1' }),
      ].join('\n') + '\n',
    )

    const { session, ws } = makeSession({ settingsDir })
    attachSessionJsonlWatcher(session, { cwd: '/work' }, 0, { recordCompactLink: vi.fn(), fixedTranscript: file })
    try {
      await ws.waitForFrame((m) => m.type === 'jsonl:status' && m.replayComplete)
      // A saved generated name takes precedence over the prompt fallback.
      expect(session.sessionTitle).toBe('Initial AI Title')
      fs.appendFileSync(
        file,
        JSON.stringify({ type: 'custom-title', customTitle: 'список-инструментов-и-сообщения', sessionId: 'conv-1' }) +
          '\n',
      )
      await ws.waitForFrame((m) => m.type === 'session:title' && m.title === 'список-инструментов-и-сообщения')
      expect(session.sessionTitle).toBe('список-инструментов-и-сообщения')
      // Subsequent ai-title in the same JSONL cannot overwrite custom-title.
      fs.appendFileSync(file, JSON.stringify({ type: 'ai-title', aiTitle: 'Auto Later', sessionId: 'conv-1' }) + '\n')
      await ws.waitForFrame((m) => m.type === 'jsonl:entries' && m.entries.some((e: any) => e.aiTitle === 'Auto Later'))
      expect(session.sessionTitle).toBe('список-инструментов-и-сообщения')
    } finally {
      session.jsonlWatcher?.stop()
    }

    // Simulated server restart: fresh session replaying the same JSONL restores custom-title.
    const { session: restarted, ws: ws2 } = makeSession({ id: 's2', settingsDir })
    attachSessionJsonlWatcher(restarted, { cwd: '/work' }, 0, { recordCompactLink: vi.fn(), fixedTranscript: file })
    try {
      await ws2.waitForFrame((m) => m.type === 'jsonl:status' && m.replayComplete)
      expect(restarted.sessionTitle).toBe('список-инструментов-и-сообщения')
      expect(titleFrames(ws2)).toContain('список-инструментов-и-сообщения')
    } finally {
      restarted.jsonlWatcher?.stop()
    }
  })

  it('publishes /rename in a Claude session continued after Antigravity -> Claude switch and resends on reattach', async () => {
    const convDir = tempDir('unified-title-')
    const nativeDir = tempDir('native-claude-')
    const unifiedFile = path.join(convDir, 'projects', computeProjectSlug(convDir), 'conv-unified.jsonl')
    const log = UnifiedLog.of(unifiedFile)
    log.append([
      {
        type: 'ai-title',
        uuid: 'a1',
        sessionId: 'conv-unified',
        engine: 'antigravity',
        aiTitle: 'Antigravity Topic',
      } as any,
    ])

    const { session, ws } = makeSession({ settingsDir: convDir })
    attachSessionJsonlWatcher(session, { cwd: '/work' }, 0, {
      recordCompactLink: vi.fn(),
      fixedTranscript: unifiedFile,
    })
    const pump = new SegmentPump({ dir: nativeDir, log, from: { file: null, pos: 0 }, since: 0 })
    try {
      await ws.waitForFrame((m) => m.type === 'jsonl:status' && m.replayComplete)
      expect(session.sessionTitle).toBe('Antigravity Topic')
      const nativeFile = path.join(nativeDir, 'claude-seg.jsonl')
      fs.writeFileSync(
        nativeFile,
        JSON.stringify({
          type: 'custom-title',
          customTitle: 'список-инструментов-и-сообщения',
          sessionId: 'claude-seg',
        }) + '\n',
      )
      pump.flush()
      await ws.waitForFrame((m) => m.type === 'session:title' && m.title === 'список-инструментов-и-сообщения')
      expect(session.sessionTitle).toBe('список-инструментов-и-сообщения')
      expect(titleFrames(ws).at(-1)).toBe('список-инструментов-и-сообщения')

      // Client reconnect (reattachSession) receives the current title immediately.
      const wsReattach = new FakeSocket()
      reattachSession(session, wsReattach as any)
      expect(titleFrames(wsReattach)).toContain('список-инструментов-и-сообщения')
      resendSessionTitle(session)
      expect(titleFrames(wsReattach)).toHaveLength(2)
    } finally {
      pump.stop()
      session.jsonlWatcher?.stop()
    }
  })

  it('handles Codex thread/name/updated and Antigravity customTitle/ai-title consistently', () => {
    const normalizer = new CodexEventNormalizer(() => 1_700_000_000_000)
    const started = normalizer.normalize('thread/started', { thread: { id: 't1', name: 'Codex Initial' } })
    expect(started).toEqual([
      { threadId: 't1', at: 1_700_000_000_000, kind: 'session.title', title: 'Codex Initial', source: 'ai' },
    ])
    const updated = normalizer.normalize('thread/name/updated', { threadId: 't1', threadName: 'Codex Renamed' })
    expect(updated).toEqual([
      { threadId: 't1', at: 1_700_000_000_000, kind: 'session.title', title: 'Codex Renamed', source: 'ai' },
    ])

    const projector = new CodexTranscriptProjector('/work')
    const rows = projector.project(updated[0]!)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ type: 'ai-title', aiTitle: 'Codex Renamed', engine: 'codex' })

    // Antigravity transcript writes both ai-title and custom-title; custom wins on carry-over.
    const dir = tempDir('agy-transcript-')
    const outFile = path.join(dir, 'agy.jsonl')
    const tr = new AntigravityTranscript(path.join(dir, 'in.jsonl'), outFile, 'agy-1', () => {})
    tr.title('Auto Agy Title')
    tr.customTitle('User Agy Title')
    const lines = fs
      .readFileSync(outFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(lines.map((l) => [l.type, l.aiTitle ?? l.customTitle])).toEqual([
      ['ai-title', 'Auto Agy Title'],
      ['custom-title', 'User Agy Title'],
    ])

    const { session: from } = makeSession({ engine: 'claude' })
    const { session: to } = makeSession({ id: 's-agy', engine: 'antigravity' })
    publishSessionTitle(from, 'User Kept Title', 'custom')
    carrySessionTitle(from, to, publishSessionTitle)
    publishSessionTitle(to, 'Late Agy Summary', 'ai')
    expect(to.sessionTitle).toBe('User Kept Title')
  })
})
