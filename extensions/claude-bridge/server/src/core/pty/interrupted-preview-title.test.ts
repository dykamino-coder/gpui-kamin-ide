import 'reflect-metadata'
import fs from 'node:fs'
import { it, expect, vi } from 'vitest'
import { start, reply, read } from './interrupted-preview.test-support'
import { repairJsonl } from './session-resume-helpers'
const h = vi.hoisted(() => ({ file: '' }))
vi.mock('../auth/tokens', () => ({ resolveToken: async () => ({ tokenId: 'fixture' }) }))
vi.mock('./session-core', () => ({ findSessionByConversation: () => undefined }))
vi.mock('../conversation/project-owner', () => ({ projectOwner: async () => ({}) }))
vi.mock('../stats/saved-transcript', () => ({ findSavedTranscript: async () => ({ file: h.file }) }))
import { createConversationTitleRoutes } from './conversation-title-routes'
it.each([true, false])('preserves a closed chat title through both repairs with LF = %s', async (lf) => {
  const { file } = start()
  h.file = file
  fs.appendFileSync(file, JSON.stringify(reply('b', 'q', 'words')) + (lf ? '\n' : ''))
  await repairJsonl(file)
  const r = await createConversationTitleRoutes().request('/api/conversations/native/title', {
    method: 'PUT',
    headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Chosen' }),
  })
  expect(r.status).toBe(200)
  expect(fs.readFileSync(file, 'utf8')).not.toContain('}{"type":"custom-title"')
  expect((await repairJsonl(file)).droppedUnparseable).toBe(0)
  expect(read(file).at(-1)).toMatchObject({ customTitle: 'Chosen' })
})
