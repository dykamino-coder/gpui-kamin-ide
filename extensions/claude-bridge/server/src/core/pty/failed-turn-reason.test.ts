// Why a turn failed stays in the chat after a restart: the resume takes the
// CLI's own error row out of the transcript, and every replay shows its reason.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { turnEndNotice } from '@kamin/bridge-client/chat-view'
import { commitSwitch } from '../conversation/switch-commit'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { loadManifest } from '../conversation/manifest'
import { slugDirOf } from '../conversation/native-paths'
import { repairJsonlTail } from './jsonl-repair'
import { noticesBefore, withBridgeNotices } from './restart-notice'

vi.mock('../logging', async (original) => ({ ...(await original<object>()), warnLog: vi.fn(), infoLog: vi.fn() }))

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'failed-turn-'))
  file = path.join(dir, 'chat.jsonl')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const said = 'Login expired · Please run /login'
const user = (uuid: string, parentUuid: string | null) => ({
  type: 'user',
  uuid,
  parentUuid,
  message: { role: 'user', content: uuid },
})
const answer = (uuid: string, parentUuid: string) => ({
  type: 'assistant',
  uuid,
  parentUuid,
  message: { id: `msg_${uuid}`, model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: uuid }] },
})
const failed = (uuid: string, parentUuid: string, extra: object = {}) => ({
  type: 'assistant',
  uuid,
  parentUuid,
  timestamp: '2027-01-01T00:00:00.000Z',
  isApiErrorMessage: true,
  error: 'authentication_failed',
  message: {
    id: '0b7f3f5e-1111-4222-8333-444455556666',
    model: '<synthetic>',
    stop_reason: 'stop_sequence',
    content: [{ type: 'text', text: said }],
  },
  ...extra,
})
const write = (...rows: object[]) => fs.writeFileSync(file, rows.map((row) => JSON.stringify(row) + '\n').join(''))
const rows = (from = file) =>
  fs
    .readFileSync(from, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as JsonlEntry)
const shown = (from = file) => withBridgeNotices(from, rows(from))
const ids = (list: readonly JsonlEntry[]) => list.map((row) => row.uuid)

it('shows each failed turn with its reason where it was, and the engine reads none of them', async () => {
  write(
    user('u1', null),
    answer('a1', 'u1'),
    user('u2', 'a1'),
    failed('f2', 'u2'),
    user('u3', 'f2'),
    failed('f3', 'u3'),
  )
  await repairJsonlTail(file)
  expect(ids(rows())).toEqual(['u1', 'a1', 'u2', 'u3'])
  expect(ids(shown())).toEqual(['u1', 'a1', 'u2', 'f2', 'u3', 'f3'])
  expect(turnEndNotice(shown()[3]!)).toMatchObject({ kind: 'authentication_failed', text: said, action: 'sign-in' })
  expect(shown()[3]).toMatchObject({ timestamp: '2027-01-01T00:00:00.000Z' })
  // A client that was away for it is told too.
  expect(ids(await noticesBefore(file, fs.statSync(file).size))).toEqual(['f2', 'f3'])
})

it('keeps a reason once over further restarts, also when a repair stopped between its two writes', async () => {
  const all = [user('u1', null), answer('a1', 'u1'), user('u2', 'a1'), failed('f2', 'u2')]
  write(...all)
  await repairJsonlTail(file)
  write(...all)
  expect(ids(shown())).toEqual(['u1', 'a1', 'u2', 'f2'])
  await repairJsonlTail(file)
  await repairJsonlTail(file)
  expect(ids(shown())).toEqual(['u1', 'a1', 'u2', 'f2'])
})

it('two failures in a row both stand at the question that stays', async () => {
  write(user('u1', null), failed('f1', 'u1'), failed('f2', 'f1'))
  await repairJsonlTail(file)
  expect(ids(shown())).toEqual(['u1', 'f1', 'f2'])
})

it("keeps neither a helper's failure nor a placeholder that names no error", async () => {
  write(
    user('u1', null),
    answer('a1', 'u1'),
    failed('s1', 'a1', { isSidechain: true }),
    failed('p1', 'a1', { isApiErrorMessage: undefined }),
  )
  await repairJsonlTail(file)
  expect(ids(shown())).toEqual(['u1', 'a1'])
  expect(fs.existsSync(`${file}.bridge-notices.jsonl`)).toBe(false)
})

it('takes the reasons along when the chat gets a log of its own', async () => {
  const settingsDir = path.join(dir, 'settings')
  file = path.join(slugDirOf(settingsDir), 'native.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  write(user('u1', null), failed('f1', 'u1'))
  await repairJsonlTail(file)
  const cut = { type: 'system', level: 'error', uuid: 'n1', parentUuid: 'u1', content: 'restarted' }
  const sidecar = `${file}.bridge-notices.jsonl`
  fs.appendFileSync(
    sidecar,
    JSON.stringify({ ...cut, interruptedPreview: { question: 'u1' }, proof: {} }) + '\n{"type":"sys',
  )
  const ref = { id: 'conv', dir: path.join(dir, 'conversation') } as Parameters<typeof unifiedLogPath>[0]
  commitSwitch({
    ref,
    from: { engine: 'claude', nativeId: 'native', settingsDir, model: 'm' },
    segment: {
      engine: 'codex',
      nativeId: 'next',
      settingsDir,
      pump: { file: null, pos: 0 },
      logStart: 0,
      startedAt: '',
    },
  } as unknown as Parameters<typeof commitSwitch>[0])
  expect(loadManifest(ref.dir)?.segments.length).toBeGreaterThan(0)
  expect(ids(shown(unifiedLogPath(ref))).slice(0, 3)).toEqual(['u1', 'f1', 'n1'])
  expect(shown(unifiedLogPath(ref))[2]).toEqual(cut)
})
