// Same polyfill as the entry point: session-core reaches the streaming proxy.
import 'reflect-metadata'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computeProjectSlug } from '../conversation/native-paths'

/** A chat deleted from the dashboard leaves nothing on the server, whichever of
 *  its transcripts was picked, and a chat that shares its directory stays
 *  whole. Real file system, database and deletion path. */
const holder = vi.hoisted(() => ({ dataDir: '', db: undefined as unknown as DuckDBConnection }))
vi.mock('../stats/database/lifecycle', () => ({
  getDataDir: () => holder.dataDir,
  getDb: async () => holder.db,
  getDbBackground: async () => holder.db,
}))

const CHAT = '11111111-2222-3333-4444-555555555555'
const PART = '22222222-2222-3333-4444-555555555555'
const OTHER = '33333333-2222-3333-4444-555555555555'
const TOKEN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

let home = ''
let instance: DuckDBInstance
let envBefore: { HOME?: string; USERPROFILE?: string } = {}
const claude = (...parts: string[]) => path.join(home, '.claude', ...parts)
const sessionDir = (name: string) => claude('bridge-sessions', TOKEN, name)
const transcript = (name: string, id: string) => claude('projects', computeProjectSlug(sessionDir(name)), `${id}.jsonl`)
/** Every file the engines' transcripts folder holds. */
const transcripts = () =>
  fs
    .readdirSync(claude('projects'), { recursive: true, withFileTypes: true })
    .flatMap((entry) => (entry.isFile() ? [entry.name] : []))
const write = (file: string, text = '{"type":"user","uuid":"u1"}\n') => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const manifest = (name: string, id: string, segments: [name: string, nativeId: string][]) =>
  write(
    path.join(sessionDir(name), MANIFEST),
    JSON.stringify({
      version: 1,
      id,
      dir: sessionDir(name),
      active: segments.length - 1,
      segments: segments.map(([dir, nativeId], i) => ({
        engine: i ? 'codex' : 'claude',
        settingsDir: sessionDir(dir),
        nativeId,
        startedAt: '2026-01-01T00:00:00.000Z',
        offset: 0,
      })),
    }),
  )
let MANIFEST = ''

async function listed(id: string, title = 'PRIVATE title') {
  await holder.db.run(
    `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted, title, chat_summary)
     VALUES (?, ?, 'owner', '2026-01-01', 0, ?, 'PRIVATE summary')`,
    [id, TOKEN, title],
  )
}
const rows = async () =>
  (
    await holder.db.runAndReadAll(
      'SELECT session_id, deleted, title, chat_summary FROM session_tokens ORDER BY session_id',
    )
  ).getRowObjects()

async function remove(id: string, query = '?rmFile=1') {
  const { registerSessionDeleteRoute } = await import('../dashboard/controllers/session-delete')
  const app = new Hono()
  registerSessionDeleteRoute(app)
  const response = await app.request(`/api/dashboard/sessions/${encodeURIComponent(id)}${query}`, { method: 'DELETE' })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-removal-'))
  holder.dataDir = path.join(home, 'data')
  envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  vi.resetModules()
  instance = await DuckDBInstance.create(':memory:')
  holder.db = await instance.connect()
  const { initSchema } = await import('../stats/database/schema')
  await initSchema(holder.db)
  MANIFEST = path.basename((await import('../conversation/manifest')).manifestPath('x'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  const { drainRollup } = await import('../stats/database/rollup')
  await drainRollup()
  holder.db.disconnectSync()
  instance.closeSync()
  for (const name of ['HOME', 'USERPROFILE'] as const)
    if (envBefore[name] === undefined) delete process.env[name]
    else process.env[name] = envBefore[name]
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

it.each([
  ['the chat', CHAT],
  ['the transcript of one of its engines', PART],
])('deletes the whole chat picked by %s', { timeout: 60_000 }, async (_name, picked) => {
  write(transcript('one', CHAT))
  write(transcript('one', CHAT) + '.bak-1-tail-2')
  write(path.join(path.dirname(transcript('one', CHAT)), CHAT, 'subagents', 'agent-a.jsonl'))
  write(path.join(sessionDir('one'), 'attachment.png'))
  write(transcript('two', PART))
  write(path.join(sessionDir('two'), 'settings.json'), '{}')
  manifest('one', CHAT, [
    ['one', CHAT],
    ['two', PART],
  ])
  write(transcript('three', OTHER))
  write(path.join(sessionDir('three'), 'settings.json'), '{}')
  write(claude('history.jsonl'), JSON.stringify({ display: 'secret', sessionId: CHAT }) + '\n')
  vi.spyOn(process, 'cwd').mockReturnValue(home)
  const { rememberAttachments, submittedAttachments } = await import('../conversation/submission-attachments')
  rememberAttachments('codex', PART, 'look', [{ path: '/a.png', name: 'a.png', ext: 'png' }])
  rememberAttachments('claude', OTHER, 'look', [{ path: '/b.png', name: 'b.png', ext: 'png' }])
  for (const id of [CHAT, PART, OTHER]) await listed(id)

  const { status, body } = await remove(picked)
  expect({ status, body: { ...body, removed: [...(body.removed as string[])].sort() } }).toEqual({
    status: 200,
    body: { ok: true, softDeleted: true, fileRemoved: true, removed: [CHAT, PART] },
  })
  expect(fs.readdirSync(claude('bridge-sessions', TOKEN))).toEqual(['three'])
  expect(transcripts()).toEqual([`${OTHER}.jsonl`])
  expect(fs.readFileSync(claude('history.jsonl'), 'utf8')).not.toContain('secret')
  expect(submittedAttachments('codex', PART, 'look')).toEqual([])
  expect(submittedAttachments('claude', OTHER, 'look')).toEqual([{ path: '/b.png', name: 'b.png', ext: 'png' }])
  expect(await rows()).toEqual([
    { session_id: CHAT, deleted: 1, title: null, chat_summary: null },
    { session_id: PART, deleted: 1, title: null, chat_summary: null },
    { session_id: OTHER, deleted: 0, title: 'PRIVATE title', chat_summary: 'PRIVATE summary' },
  ])
  // The client that deleted its own chat asks the same and finds nothing left.
  expect((await remove(CHAT)).body).toEqual({ ok: true, softDeleted: false, fileRemoved: false, removed: [CHAT] })
})

it('keeps the chat /clear started in the same directory, with its engines', { timeout: 60_000 }, async () => {
  write(transcript('one', CHAT))
  write(transcript('one', OTHER))
  write(transcript('two', PART))
  write(path.join(sessionDir('one'), 'settings.json'), '{}')
  write(path.join(sessionDir('one'), `choice-${CHAT}.json`), '{}')
  manifest('one', OTHER, [
    ['one', OTHER],
    ['two', PART],
  ])
  write(path.join(sessionDir('two'), 'settings.json'), '{}')
  for (const id of [CHAT, OTHER]) await listed(id)

  expect((await remove(CHAT)).status).toBe(200)
  expect(fs.existsSync(transcript('one', CHAT))).toBe(false)
  expect(fs.readdirSync(sessionDir('one')).sort()).toEqual([MANIFEST, 'settings.json'].sort())
  expect(fs.existsSync(transcript('one', OTHER))).toBe(true)
  expect(fs.existsSync(transcript('two', PART))).toBe(true)
  // The last chat of the directory takes it along.
  expect((await remove(OTHER)).status).toBe(200)
  expect(fs.readdirSync(claude('bridge-sessions', TOKEN))).toEqual([])
  expect(transcripts()).toEqual([])
})

it('keeps the directory of a running chat that has no transcript yet', { timeout: 60_000 }, async () => {
  const { removeSessionDirectory } = await import('./conversation-removal')
  write(path.join(sessionDir('one'), 'settings.json'), '{}')
  write(path.join(sessionDir('one'), 'mark'))
  const gone = () =>
    removeSessionDirectory(sessionDir('one'), path.join(sessionDir('one'), 'mark'), new Set([CHAT]), live)
  const live = [{ settingsDir: sessionDir('one') }]
  gone()
  expect(fs.readdirSync(sessionDir('one'))).toEqual(['settings.json'])
  live.pop()
  gone()
  expect(fs.existsSync(sessionDir('one'))).toBe(false)
})

it('deletes a transcript whose session directory is gone, and its archived copy', { timeout: 60_000 }, async () => {
  const file = transcript('gone', CHAT)
  write(file)
  write(file + '.bak-1-tail-2')
  const { archiveTranscript } = await import('./transcript-archive')
  expect(await archiveTranscript(file, CHAT)).toBe(true)
  const copies = () => fs.readdirSync(holder.dataDir, { recursive: true }).filter((name) => String(name).includes(CHAT))
  // The index of a long log is a file beside it, held open by its reader (in
  // memory where the path is too long for SQLite, as here on Windows).
  fs.appendFileSync(file, JSON.stringify({ type: 'user', uuid: 'long', text: 'x'.repeat(3 << 20) }) + '\n')
  const { UnifiedLog } = await import('../conversation/unified-log')
  expect((await UnifiedLog.ready(file)).has('long')).toBe(true)
  await listed(CHAT)
  await holder.db.run('INSERT INTO jsonl_offsets (file_path, last_offset) VALUES (?, 0)', [
    file.split(path.sep).join('/'),
  ])
  fs.mkdirSync(claude('bridge-sessions', TOKEN), { recursive: true })
  expect((await remove(CHAT)).body).toMatchObject({ fileRemoved: true })
  expect(fs.readdirSync(path.dirname(file))).toEqual([])
  expect(copies()).toEqual([])
})

it('leaves the session listed when its chat could not be deleted, and only unlists it without rmFile', async () => {
  write(transcript('one', CHAT))
  write(path.join(sessionDir('one'), 'settings.json'), '{}')
  await listed(CHAT)
  expect(await remove(CHAT, '')).toMatchObject({ status: 200, body: { softDeleted: true, fileRemoved: false } })
  expect(await rows()).toMatchObject([{ deleted: 1, title: 'PRIVATE title' }])
  expect(fs.existsSync(transcript('one', CHAT))).toBe(true)
  await holder.db.run('UPDATE session_tokens SET deleted = 0')
  const { ConversationDeletionError } = await import('./deletion-error')
  vi.doMock('./session-core', () => ({
    deleteSessionByConversationId: async () => {
      throw new ConversationDeletionError('active', 'close the chat')
    },
  }))
  expect(await remove(CHAT)).toEqual({ status: 409, body: { error: 'close the chat', code: 'active' } })
  expect(await rows()).toMatchObject([{ deleted: 0 }])
  vi.doUnmock('./session-core')
})
