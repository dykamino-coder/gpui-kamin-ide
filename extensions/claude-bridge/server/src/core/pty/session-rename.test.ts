import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { computeProjectSlug } from '../conversation/native-paths'
import { submitTextToSession } from './session-io'
import { setSessionPromptReady } from './session-input-coordinator'
import { deriveTitleFromEntries, parseRenameCommand } from './session-rename'
import { antigravityContinuation } from './antigravity-journal'
import { antigravityDatabase } from './antigravity-database'
import type { LogItem } from '../conversation/log-read'
import { wire } from '../../../test-support/native-format-map/protobuf'

vi.mock('../conversation/media', () => ({ nativeMedia: async (items: readonly LogItem[]) => items }))

class FakeSocket extends EventEmitter {
  readyState = 1
  bufferedAmount = 0
  frames: any[] = []
  send = vi.fn((raw: string, optsOrCb?: unknown, cb?: (err?: Error) => void) => {
    this.frames.push(JSON.parse(raw))
    if (typeof optsOrCb === 'function') (optsOrCb as (err?: Error) => void)()
    else if (typeof cb === 'function') cb()
  })
}

const dirs: string[] = []
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function makePtySession(engine: 'claude' | 'antigravity', settingsDir: string, convId: string) {
  const ws = new FakeSocket()
  const writes: string[] = []
  const customTitles: string[] = []
  const session = {
    id: `s-${engine}`,
    engine,
    pty: {
      cols: 80,
      rows: 24,
      kill: vi.fn(),
      resize: vi.fn(),
      write: vi.fn((d: string) => writes.push(d)),
      onData: vi.fn(() => ({ dispose: () => {} })),
    },
    ws,
    userName: 'tester',
    tokenId: 'tok-1',
    settingsDir,
    cwd: '/work/demo',
    state: 'running',
    lastActivityAt: new Date(),
    sessionTitle: null,
    cliConversationId: convId,
    onCustomTitle: (t: string) => customTitles.push(t),
  } as unknown as PtySession
  setSessionPromptReady(session, true)
  return { session, ws, writes, customTitles }
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('cross-engine /rename and bare /rename (magic-wand button)', () => {
  it('parses bare /rename and explicit /rename <title>', () => {
    expect(parseRenameCommand('/rename')).toEqual({ name: '' })
    expect(parseRenameCommand('  /rename   ')).toEqual({ name: '' })
    expect(parseRenameCommand('/rename список-инструментов')).toEqual({ name: 'список-инструментов' })
    expect(parseRenameCommand('please /rename this')).toBeNull()
  })

  it('derives a concise title from conversation entries: the first user prompt, the next one when renaming', () => {
    const entries = [
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'Fix hibernation bug in bridge server' } },
      { type: 'user', uuid: 'u2', message: { role: 'user', content: 'Add SessionEnd receipt verification' } },
    ] as any[]
    expect(deriveTitleFromEntries(entries)).toBe('Fix hibernation bug in bridge server')
    expect(deriveTitleFromEntries(entries, 'Fix hibernation bug in bridge server')).toBe(
      'Add SessionEnd receipt verification',
    )
  })

  it('Antigravity: rewrites bare /rename without locking out agy native title, while explicit /rename locks custom', async () => {
    const settingsDir = tempDir('agy-rename-')
    const slugDir = path.join(settingsDir, 'projects', computeProjectSlug(settingsDir))
    fs.mkdirSync(slugDir, { recursive: true })
    fs.writeFileSync(
      path.join(slugDir, 'agy-conv.jsonl'),
      JSON.stringify({
        type: 'user',
        uuid: 'u1',
        sessionId: 'agy-conv',
        message: { role: 'user', content: 'Implement dark mode toggle for sidebar' },
      }) + '\n',
    )

    const { session, ws, writes, customTitles } = makePtySession('antigravity', settingsDir, 'agy-conv')
    submitTextToSession(session, '/rename')
    await vi.waitFor(() => expect(writes.join('')).toContain('/rename Implement dark mode toggle for sidebar'))
    expect(session.sessionTitle).toBe('Implement dark mode toggle for sidebar')
    expect(customTitles).toEqual([])
    expect(
      ws.frames.some((m) => m.type === 'session:title' && m.title === 'Implement dark mode toggle for sidebar'),
    ).toBe(true)

    // Native agy summary DB title (ai rank) can refine a bare /rename result.
    const { publishSessionTitle } = await import('./session-io')
    publishSessionTitle(session, 'Sidebar Dark Mode Toggle', 'ai')
    expect(session.sessionTitle).toBe('Sidebar Dark Mode Toggle')

    // Explicit /rename <name> records custom-title and locks out later ai titles.
    submitTextToSession(session, '/rename Моя тема')
    await vi.waitFor(() => expect(customTitles).toEqual(['Моя тема']))
    publishSessionTitle(session, 'Later Agy Summary', 'ai')
    expect(session.sessionTitle).toBe('Моя тема')
  })

  it('Claude: passes bare /rename straight to CLI without rewriting', async () => {
    const settingsDir = tempDir('claude-rename-')
    const { session, writes } = makePtySession('claude', settingsDir, 'claude-conv')
    submitTextToSession(session, '/rename')
    await vi.waitFor(() => expect(writes.join('')).toContain('/rename'))
    expect(writes.join('')).not.toContain('/rename Chat in')
  })

  it('Codex: intercepts bare /rename and /rename <name> without sending a model turn', async () => {
    const settingsDir = tempDir('codex-rename-')
    const slugDir = path.join(settingsDir, 'projects', computeProjectSlug(settingsDir))
    fs.mkdirSync(slugDir, { recursive: true })
    const transcript = path.join(slugDir, 't-codex.jsonl')
    fs.writeFileSync(
      transcript,
      JSON.stringify({
        type: 'user',
        uuid: 'u1',
        sessionId: 't-codex',
        message: { role: 'user', content: 'Refactor SQLite migration script' },
      }) + '\n',
    )
    const { session, ws } = makePtySession('claude', settingsDir, 't-codex')
    session.engine = 'codex'
    const send = vi.fn(async () => {})
    const rename = vi.fn(async () => {})
    const { CodexSessionBinding } = await import('./codex-session-binding')
    const binding = new CodexSessionBinding(
      session,
      {
        conversationId: () => 't-codex',
        events: { subscribe: () => () => {} },
        subagents: { subscribe: () => () => {}, ids: [] },
        host: { rpc: { request: async () => ({ data: [], nextCursor: null }) } },
        send,
        rename,
        compact: vi.fn(),
        interrupt: vi.fn(),
        stop: vi.fn(),
        model: 'gpt-5',
        hostRetired: false,
      } as any,
      {
        account: { status: async () => ({ loggedIn: true }), limits: async () => null },
        models: { known: () => undefined },
      } as any,
      transcript,
      '/work/demo',
      { reopen: vi.fn(), onDead: vi.fn() },
    )
    binding.submit('/rename', 'sub-1')
    await vi.waitFor(() => expect(rename).toHaveBeenCalledWith('Refactor SQLite migration script'))
    expect(send).not.toHaveBeenCalled()
    expect(session.sessionTitle).toBe('Refactor SQLite migration script')
    expect(ws.frames.some((m) => m.type === 'session:title' && m.title === 'Refactor SQLite migration script')).toBe(
      true,
    )

    binding.submit('/rename ручное-имя', 'sub-2')
    await vi.waitFor(() => expect(rename).toHaveBeenCalledWith('ручное-имя'))
    expect(session.sessionTitle).toBe('ручное-имя')
    expect(fs.readFileSync(transcript, 'utf8')).toContain('"customTitle":"ручное-имя"')
    binding.dispose()
  })
})

describe('Antigravity native continuation seeding: workspace metadata and no 0-step stubs', () => {
  it('writes trajectory_metadata_blob with workspace_uris and created_at when seeding', async () => {
    const home = tempDir('agy-home-')
    const workspace = tempDir('agy-workspace-')
    vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)

    const items: LogItem[] = [
      {
        offset: 0,
        end: 100,
        entry: {
          uuid: 'u1',
          timestamp: '2026-12-06T10:00:00.000Z',
          type: 'user',
          message: { role: 'user', content: 'Explain the bridge architecture' },
        },
      },
      {
        offset: 100,
        end: 200,
        entry: {
          uuid: 'a1',
          timestamp: '2026-12-06T10:00:05.000Z',
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Bridge connects IDE and CLIs.' }] },
        },
      },
    ]

    const result = await antigravityContinuation.seed!(
      { engine: 'antigravity', model: null, settingsDir: home },
      items,
      { conversationId: 'conv-seed', log: '', cwd: workspace },
    )
    expect(result.kind).toBe('seeded')
    if (result.kind !== 'seeded') return

    const db = new Database(antigravityDatabase(result.nativeId)!, { readonly: true })
    try {
      const stepsCount = (db.prepare('SELECT COUNT(*) AS n FROM steps').get() as { n: number }).n
      expect(stepsCount).toBe(2)
      const blob = db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get() as
        { data: Buffer } | undefined
      expect(blob?.data).toBeTruthy()
      const fields = wire(blob!.data)
      const expectedUri = pathToFileURL(path.resolve(workspace)).href
      const workspaceUriField = fields.find((f) => f.number === 7)
      expect(Buffer.from(workspaceUriField!.value as Buffer).toString('utf8')).toBe(expectedUri)
      const createdAtField = fields.find((f) => f.number === 2)
      expect(createdAtField).toBeDefined()
      const tsFields = wire(createdAtField!.value as Buffer)
      expect(tsFields.find((f) => f.number === 1)?.value).toBe(
        Math.floor(Date.parse('2026-12-06T10:00:00.000Z') / 1000),
      )
    } finally {
      db.close()
    }
  })

  it('never creates an empty 0-step database stub when there are no portable steps to seed', async () => {
    const home = tempDir('agy-empty-')
    vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
    const result = await antigravityContinuation.seed!({ engine: 'antigravity', model: null, settingsDir: home }, [], {
      conversationId: 'conv-empty',
      log: '',
      cwd: home,
    })
    expect(result).toEqual({ kind: 'fallback', reason: 'native_seed_failed', detail: 'no steps to seed' })
    const convsDir = path.join(home, '.gemini', 'antigravity-cli', 'conversations')
    expect(fs.existsSync(convsDir) ? fs.readdirSync(convsDir) : []).toEqual([])
  })
})
