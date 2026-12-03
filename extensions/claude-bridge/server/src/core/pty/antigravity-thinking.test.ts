import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import {
  antigravityPlannerPreview,
  antigravityThinking,
  antigravityThinkingExpanded,
  nativeThinkingDuration,
} from './antigravity-thinking'

const varint = (n: number): Buffer => {
  const bytes: number[] = []
  do {
    bytes.push((n % 128) | (n >= 128 ? 128 : 0))
    n = Math.floor(n / 128)
  } while (n)
  return Buffer.from(bytes)
}
const message = (field: number, bytes: Buffer) => Buffer.concat([varint(field * 8 + 2), varint(bytes.length), bytes])
const payload = (seconds: number, nanos: number) =>
  message(20, message(11, Buffer.concat([Buffer.from([8]), varint(seconds), Buffer.from([16]), varint(nanos)])))

it.each([
  [
    'growing answer',
    15,
    8,
    message(20, Buffer.concat([message(1, Buffer.from('Привет')), message(3, Buffer.from('Thought'))])),
    { step_index: 4, content: 'Привет', thinking: 'Thought' },
  ],
  [
    'thinking before text',
    15,
    8,
    message(20, message(3, Buffer.from('Thought'))),
    { step_index: 4, content: '', thinking: 'Thought' },
  ],
  ['finished answer', 15, 3, message(20, message(1, Buffer.from('Done'))), undefined],
  ['tool step', 1, 8, message(20, message(1, Buffer.from('Not a planner'))), undefined],
  ['truncated write', 15, 8, Buffer.from([162, 1, 100]), undefined],
  ['unknown text encoding', 15, 8, message(20, Buffer.from([8, 1])), undefined],
] as const)('reads a transient native preview: %s', (_name, type, status, bytes, expected) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-preview-'))
  const id = '44f4c72d-53ff-4af7-8e70-edb4970f205e'
  try {
    fs.mkdirSync(path.join(root, 'conversations'))
    const file = path.join(root, 'conversations', `${id}.db`)
    const db = new Database(file)
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)')
    const insert = db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)')
    insert.run(1, 15, 8, message(20, message(1, Buffer.from('Older unfinished row'))))
    insert.run(4, type, status, bytes)
    db.close()
    const before = fs.readFileSync(file)
    expect(antigravityPlannerPreview(root, id)).toEqual(expected)
    expect(fs.readFileSync(file)).toEqual(before)
    expect(antigravityPlannerPreview(root, '../outside')).toBeUndefined()
    expect(antigravityPlannerPreview(root, '30af9b66-c0a6-40a8-95d3-85658961ef92')).toBeUndefined()
    expect(fs.readdirSync(path.join(root, 'conversations'))).toEqual([`${id}.db`])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  ['native duration', payload(6, 399529872), 6399.529872],
  ['zero duration', payload(0, 0), 0],
  ['no planner', Buffer.alloc(0), undefined],
  ['no duration', message(20, Buffer.alloc(0)), undefined],
  ['truncated', Buffer.from([162, 1, 100]), undefined],
  ['invalid nanos', payload(1, 1000000000), undefined],
  ['oversized', Buffer.alloc(4 * 1024 * 1024 + 1), undefined],
] as const)('%s never estimates an absent native duration', (_name, bytes, expected) => {
  expect(nativeThinkingDuration(bytes)).toBe(expected)
})

it('reads only the requested native planner step and the CLI display setting', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-thinking-'))
  const id = '30af9b66-c0a6-40a8-95d3-85658961ef92'
  try {
    fs.mkdirSync(path.join(root, 'conversations'))
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ showThinking: false }))
    const db = new Database(path.join(root, 'conversations', `${id}.db`))
    db.exec('CREATE TABLE steps (idx INTEGER, step_type INTEGER, step_payload BLOB)')
    db.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(1, 15, payload(6, 399529872))
    db.prepare('INSERT INTO steps VALUES (?, ?, ?)').run(2, 1, payload(99, 0))
    db.close()
    expect(antigravityThinking(root, id, 1)).toEqual({ thinkingExpanded: false, thinkingDurationMs: 6399.529872 })
    expect(antigravityThinking(root, id, 2)).toEqual({ thinkingExpanded: false })
    expect(antigravityThinking(root, '../outside', 1)).toEqual({ thinkingExpanded: false })
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ showThinking: true }))
    expect(antigravityThinking(root, id, 3)).toEqual({ thinkingExpanded: true })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  ['ON', '{"showThinking":true}', true],
  ['explicit OFF', '{"showThinking":false}', false],
  ['native OFF removes key', '{"model":"native-model"}', false],
  ['invalid preference', '{"showThinking":"false"}', undefined],
  ['incomplete write', '{', undefined],
  ['invalid settings shape', '[]', undefined],
  ['missing file', undefined, undefined],
] as const)('follows the native /thinking setting: %s', (_name, contents, expected) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-thinking-setting-'))
  try {
    if (contents !== undefined) fs.writeFileSync(path.join(root, 'settings.json'), contents)
    expect(antigravityThinkingExpanded(root)).toBe(expected)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
