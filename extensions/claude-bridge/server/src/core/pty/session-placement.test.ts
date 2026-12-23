import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { MANIFEST_FILE, resetManifestCacheForTests } from '../conversation/manifest'
import { transcriptPathOf } from '../conversation/native-paths'
import type { SessionConfig } from '../types/pty'

const h = vi.hoisted(() => ({ dir: '' }))
vi.mock('./session-resume-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./session-resume-helpers')>()),
  findOrRecreateSettingsDir: async () => h.dir,
  resolveNewestInChain: async () => null,
}))
const { placeConversation } = await import('./session-placement')

const ID = '11111111-2222-4333-8444-555555555555'
const root = mkdtempSync(path.join(tmpdir(), 'placement-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
beforeEach(() => {
  resetManifestCacheForTests()
  h.dir = path.join(root, 'chat')
  mkdirSync(h.dir, { recursive: true })
})

const place = (config: Partial<SessionConfig>) => placeConversation('token', 'session', config as SessionConfig)

it('does not open a chat of several engines as a Claude chat when its manifest cannot be read', async () => {
  const log = transcriptPathOf(h.dir, ID)
  mkdirSync(path.dirname(log), { recursive: true })
  writeFileSync(log, '{"type":"user","uuid":"a"}\n')
  writeFileSync(path.join(h.dir, MANIFEST_FILE), '{"version":1,')
  await expect(place({ resumeConversationId: ID })).rejects.toThrow('conversation.json')
  await expect(place({ resumeConversationId: ID, conversation: { id: ID, dir: h.dir } })).rejects.toThrow(
    'conversation.json',
  )
  expect(readFileSync(log, 'utf8')).toBe('{"type":"user","uuid":"a"}\n')
  rmSync(path.join(h.dir, MANIFEST_FILE))
  expect((await place({ resumeConversationId: ID })).engine).toBe('claude')
  rmSync(path.dirname(log), { recursive: true, force: true })
})
