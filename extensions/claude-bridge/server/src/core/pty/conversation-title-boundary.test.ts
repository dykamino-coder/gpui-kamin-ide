import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createConversationTitleRoutes } from './conversation-title-routes'
import { transcriptPathOf } from '../conversation/native-paths'
import { repairJsonl } from './session-resume-helpers'
import { appendRecord } from '../conversation/journal-record'

const state = vi.hoisted(() => ({ file: '', dir: '', open: false }))
vi.mock('../auth/tokens', () => ({ resolveToken: async () => ({ tokenId: 'fixture' }) }))
vi.mock('./session-core', () => ({
  findSessionByConversation: () => (state.open ? { settingsDir: state.dir, id: 'native' } : undefined),
}))
vi.mock('./session-io', () => ({ publishSessionTitle: vi.fn() }))
vi.mock('../conversation/project-owner', () => ({ projectOwner: async () => ({}) }))
vi.mock('../stats/saved-transcript', () => ({ findSavedTranscript: async () => ({ file: state.file }) }))

function setup(open = false) {
  state.open = open
  state.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-title-'))
  state.file = transcriptPathOf(state.dir, 'native')
  fs.mkdirSync(path.dirname(state.file), { recursive: true })
  return state.file
}
afterEach(() => fs.rmSync(state.dir, { recursive: true, force: true }))
function rename() {
  return createConversationTitleRoutes().request('/api/conversations/native/title', {
    method: 'PUT',
    headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Chosen' }),
  })
}
it.each([true, false])('keeps the completed answer and the new name through repair (open = %s)', async (open) => {
  const file = setup(open)
  const last = {
    type: 'assistant',
    uuid: 'a',
    message: {
      role: 'assistant',
      id: 'msg_1',
      model: 'fixture',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Привет 🪴' }],
    },
  }
  fs.writeFileSync(file, JSON.stringify(last))
  await repairJsonl(file)
  expect((await rename()).status).toBe(200)
  expect((await repairJsonl(file)).droppedUnparseable).toBe(0)
  expect(
    fs
      .readFileSync(file, 'utf8')
      .trimEnd()
      .split('\n')
      .map((s) => JSON.parse(s)),
  ).toEqual([last, expect.objectContaining({ type: 'custom-title', customTitle: 'Chosen' })])
})
it('does not recreate a deleted closed journal', async () => {
  const file = setup()
  expect((await rename()).status).toBe(404)
  expect(fs.existsSync(file)).toBe(false)
})
it.each(['', '{}\n', '{}\r\n', '{}\r', '{"part":', '{}'])('appends a separate row after %j', (before) => {
  const file = setup()
  fs.writeFileSync(file, before)
  const bytes = appendRecord(file, { name: '字' })
  const after = before + (before && !before.endsWith('\n') ? '\n' : '') + '{"name":"字"}\n'
  expect(fs.readFileSync(file, 'utf8')).toBe(after)
  expect(bytes).toBe(Buffer.byteLength(after) - Buffer.byteLength(before))
})
