//! Старые идентификаторы принадлежат той же беседе, пока она не удалена.
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { computeProjectSlug } from '../conversation/native-paths'
const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))

it('purges earlier ids of a segment as well as the current one', { timeout: 60000 }, async ({ onTestFinished }) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lineage-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  holder.dataDir = path.join(home, 'data')
  onTestFinished(() => {
    vi.unstubAllEnvs()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const TOKEN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    CONV = 'chat',
    OTHER = 'other'
  const claude = (...parts: string[]) => path.join(home, '.claude', ...parts)
  function write(file: string, text: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  const historyLine = (sessionId: string, display: string) => JSON.stringify({ sessionId, display })
  const dir = claude('bridge-sessions', TOKEN, 'shared')
  const settingsDir = claude('bridge-sessions', TOKEN, 'part')
  const slug = claude('projects', computeProjectSlug(settingsDir))
  const prior = 'earlier-native'
  const nativeId = 'current-native'
  const row = '{"type":"user","uuid":"u"}\n'
  fs.mkdirSync(settingsDir, { recursive: true })
  write(
    path.join(dir, 'conversation.json'),
    JSON.stringify({
      version: 1,
      id: CONV,
      dir,
      active: 0,
      segments: [{ engine: 'claude', settingsDir, nativeId, previousNativeIds: [prior, prior] }],
    }),
  )
  write(claude('projects', computeProjectSlug(dir), CONV + '.jsonl'), row)
  for (const id of [prior, nativeId]) write(path.join(slug, id + '.jsonl'), row)
  const bak = path.join(slug, prior + '.jsonl.bak-1-tail-0')
  write(bak, row)
  const other = historyLine(OTHER, 'keep')
  write(claude('history.jsonl'), [historyLine(prior, 'remove'), other, ''].join('\n'))
  const { deleteSessionByConversationId } = await import('./session-core')
  const { conversationOf } = await import('./conversation-removal')
  expect(await conversationOf(TOKEN, prior)).toEqual({ id: CONV, ids: [CONV, nativeId, prior] })
  const { holdOpening } = await import('./conversation-gate')
  const release = holdOpening(TOKEN, prior)
  try {
    await expect(deleteSessionByConversationId(CONV, 'owner', TOKEN)).rejects.toMatchObject({ code: 'active' })
  } finally {
    release()
  }
  expect(fs.existsSync(bak)).toBe(true)
  await deleteSessionByConversationId(CONV, 'owner', TOKEN)
  expect.soft(fs.existsSync(bak)).toBe(false)
  expect(fs.readFileSync(claude('history.jsonl'), 'utf8')).toBe(other + '\n')
})
