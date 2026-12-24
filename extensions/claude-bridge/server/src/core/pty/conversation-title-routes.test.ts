import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { acceptSessionTitle, extractTranscriptTitle, type TitleSource } from './session-title'
import { buildDashboardInit } from '../server/dashboard-feed'

const h = vi.hoisted(() => ({ session: undefined as PtySession | undefined, root: '' }))
vi.mock('../auth/tokens', () => ({
  resolveToken: async (token: string) => (token === 'owner' ? { tokenId: 'owner', userName: 'Owner' } : null),
}))
vi.mock('./session-core', () => ({
  findSessionByConversation: (token: string) => (token === 'owner' ? h.session : undefined),
}))
vi.mock('./session-io', () => ({
  publishSessionTitle: (session: PtySession, title: string, source: TitleSource) =>
    acceptSessionTitle(session, title, source),
}))
vi.mock('../conversation/native-paths', async (original) => ({
  ...(await original<typeof import('../conversation/native-paths')>()),
  projectsDir: () => h.root,
}))
vi.mock('../conversation/project-owner', () => ({
  projectOwner: async () => ({ owns: (slug: string) => slug === 'owned' }),
}))
import { createConversationTitleRoutes } from './conversation-title-routes'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
  h.session = undefined
})
function root() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxcpu-title-'))
  roots.push(dir)
  h.root = dir
  return dir
}
function rename(title: string, token = 'owner', id = 'conversation', source = 'custom') {
  return createConversationTitleRoutes().request(`/api/conversations/${id}/title`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, source }),
  })
}

it.each(['claude', 'codex', 'antigravity'])(
  '%s renamed saved session is shown in admin and survives replay',
  async (engine) => {
    const dir = root()
    h.session = {
      id: 'live',
      tokenId: 'owner',
      engine,
      state: 'running',
      conversation: { id: 'conversation', dir },
      createdAt: new Date(),
      lastActivityAt: new Date(),
      sessionTitle: 'First prompt',
    } as PtySession
    // Keep the real log writer, with its native project path inside our owned fixture.
    const native = await import('../conversation/native-paths')
    const file = path.join(native.slugDirOf(dir), 'conversation.jsonl')
    roots.push(path.dirname(file))
    expect((await rename('Matrix')).status).toBe(200)
    await buildDashboardInit({ sessions: () => [h.session!], persisted: async () => new Map() }, (snapshot) => {
      expect(snapshot.data.ptySessions[0]?.sessionTitle).toBe('Matrix')
    })
    const record = JSON.parse(fs.readFileSync(file, 'utf8').trim())
    const restarted = { tokenId: 'owner', sessionTitle: null } as PtySession
    const title = extractTranscriptTitle(record)!
    acceptSessionTitle(restarted, title.title, title.source)
    expect(restarted.sessionTitle).toBe('Matrix')
  },
)

it('renames an owned closed transcript without creating an engine or touching foreign data', async () => {
  const dir = root()
  for (const slug of ['owned', 'foreign']) {
    fs.mkdirSync(path.join(dir, slug))
    fs.writeFileSync(path.join(dir, slug, 'conversation.jsonl'), '')
  }
  expect((await rename('Saved name')).status).toBe(200)
  expect(fs.readFileSync(path.join(dir, 'owned', 'conversation.jsonl'), 'utf8')).toContain('Saved name')
  expect(fs.readFileSync(path.join(dir, 'foreign', 'conversation.jsonl'), 'utf8')).toBe('')
  expect((await rename('No', 'stranger')).status).toBe(401)
  expect((await rename('No', 'owner', 'missing')).status).toBe(404)
  expect((await rename('')).status).toBe(400)
})

// Live acceptance 1.0.182-b (TITLE-DEFAULT-NAME-182): candidate clients send the
// IDE's automatic "Session N" as source 'saved'. It is answered and dropped.
it.each(['claude', 'codex', 'antigravity'])(
  '%s: an automatic IDE name from an older client neither titles nor is stored',
  async (engine) => {
    const dir = root()
    h.session = {
      id: 'live',
      tokenId: 'owner',
      engine,
      settingsDir: dir,
      cliConversationId: 'conversation',
      sessionTitle: null,
    } as PtySession
    expect((await rename('Session 112', 'owner', 'conversation', 'saved')).status).toBe(200)
    expect(h.session.sessionTitle).toBeNull()
    acceptSessionTitle(h.session, 'First question', 'prompt')
    expect((await rename('Session 112', 'owner', 'conversation', 'saved')).status).toBe(200)
    expect(h.session.sessionTitle).toBe('First question')
    expect(fs.readdirSync(dir)).toEqual([])
    // A closed chat is not written either.
    h.session = undefined
    fs.mkdirSync(path.join(dir, 'owned'))
    fs.writeFileSync(path.join(dir, 'owned', 'conversation.jsonl'), '')
    expect((await rename('Session 112', 'owner', 'conversation', 'saved')).status).toBe(200)
    expect(fs.readFileSync(path.join(dir, 'owned', 'conversation.jsonl'), 'utf8')).toBe('')
  },
)

it.each(['claude', 'codex', 'antigravity'])('%s native prompt echoes never lock out engine titles', async (engine) => {
  const dir = root()
  h.session = {
    id: 'live',
    tokenId: 'owner',
    engine,
    settingsDir: dir,
    cliConversationId: 'conversation',
    sessionTitle: null,
  } as PtySession
  acceptSessionTitle(h.session, 'First question', 'prompt')
  expect((await rename('First question', 'owner', 'conversation', 'saved')).status).toBe(200)
  expect(fs.readdirSync(dir)).toEqual([])
  acceptSessionTitle(h.session, 'Engine topic', engine === 'claude' ? 'osc' : 'ai')
  expect(h.session.sessionTitle).toBe('Engine topic')
  expect((await rename('Stale cached topic', 'owner', 'conversation', 'saved')).status).toBe(200)
  expect(h.session.sessionTitle).toBe('Engine topic')
  expect(fs.readdirSync(dir)).toEqual([])
  expect((await rename('Human topic')).status).toBe(200)
  acceptSessionTitle(h.session, 'Late generated topic', 'ai')
  expect(h.session.sessionTitle).toBe('Human topic')
})
