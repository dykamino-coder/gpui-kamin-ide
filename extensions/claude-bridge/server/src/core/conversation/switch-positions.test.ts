// A chat that changed its model has marks beside its transcript. The first
// engine switch writes them into the conversation log, which moves its rows.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { buildHandoff } from '../engine/handoff'
import { handoffSource } from './switch-history'
import { deliverSwitchTail } from './switch-tail'
import { commitSwitch } from './switch-commit'
import { planSwitch } from './switch-plan'
import { unifiedLogPath } from './conversation-ref'
import { slugDirOf } from './native-paths'
import { appendSingleEngineSwitch, buildSwitchEntry } from './switch-record'
import { readLogEntries } from './log-read'

const nativeId = '44444444-4444-4444-8444-444444444444'
let tmp = ''
let native = ''
let settingsDir = ''

const row = (i: number): string =>
  `${JSON.stringify({
    type: i % 2 ? 'assistant' : 'user',
    uuid: `0000000${i}-0000-4000-bf40-61b860000000`,
    parentUuid: null,
    sessionId: nativeId,
    timestamp: `2026-12-24T10:00:0${i}Z`,
    message: { role: i % 2 ? 'assistant' : 'user', content: `text ${i}` },
  })}\n`
const rows = Array.from({ length: 8 }, (_, i) => row(i))
/** Byte where row `i` starts in the chat's own transcript. */
const at = (i: number): number => Buffer.byteLength(rows.slice(0, i).join(''))
const uuidOfText = (text: string): string => (JSON.parse(text) as { uuid: string }).uuid
const uuidOf = (i: number): string => uuidOfText(rows[i]!)
const mark = (i: number, model: string): JsonlEntry & { uuid?: string } => {
  const entry = buildSwitchEntry({
    from: { engine: 'claude', model: 'claude-sonnet-5-6' },
    to: { engine: 'claude', model, label: model },
    sessionId: nativeId,
    parentUuid: uuidOf(i - 1),
  })
  appendSingleEngineSwitch(native, at(i), entry)
  return entry
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-positions-'))
  for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, tmp)
  vi.stubEnv('CLAUDE_BRIDGE_DATA_DIR', path.join(tmp, 'data'))
  settingsDir = path.join(tmp, 'claude')
  native = path.join(slugDirOf(settingsDir), `${nativeId}.jsonl`)
  fs.mkdirSync(path.dirname(native), { recursive: true })
  fs.writeFileSync(native, rows.join(''))
})

afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const plan = async () =>
  (await planSwitch({
    manifest: null,
    sessionsDir: path.join(tmp, 'sessions'),
    from: { engine: 'claude', nativeId, settingsDir, model: 'claude-opus-5-6' },
    target: { engine: 'codex', model: 'gpt-5.4' },
  }))!

it('keeps the exact merged history when the last model mark becomes an interior row', async () => {
  const first = mark(2, 'claude-opus-5-6')
  const last = mark(8, 'claude-haiku-5-5')
  const switching = await plan()
  const source = {
    ...handoffSource(switching.ref, null, switching.from, switching.segment.engine),
    switchMarker: switching.switchMarker,
  }
  const merged = rows.map((line) => JSON.parse(line) as JsonlEntry)
  merged.splice(2, 0, first)
  merged.push(last)
  const check = () => {
    const expected = buildHandoff(merged, source)!.text
    expect(switching.segment.pendingContext).toBe(expected)
    expect(switching.segment.contextBytes).toBe(Buffer.byteLength(expected))
  }
  check()
  fs.appendFileSync(native, row(8) + row(9))
  merged.push(JSON.parse(row(8)), JSON.parse(row(9)))
  await deliverSwitchTail(switching, undefined, null)
  check()
})

it('keeps every saved position on its own row when the log takes the model marks', async () => {
  mark(2, 'claude-opus-5-6')
  mark(6, 'claude-haiku-5-5')
  const switching = await plan()
  // The joining engine read up to row 4 and holds the conversation from row 3.
  switching.segment.contextFrom = at(3)
  switching.segment.syncedTo = at(4)
  const manifest = commitSwitch(switching)
  const log = unifiedLogPath(switching.ref)
  const joined = manifest.segments[manifest.active]!
  expect(readLogEntries(log, joined.contextFrom)[0]!.entry.uuid).toBe(uuidOf(3))
  expect(readLogEntries(log, joined.syncedTo)[0]!.entry.uuid).toBe(uuidOf(4))
  const left = manifest.segments[0]!.ownRanges![0]!
  expect(readLogEntries(log, left.from, left.to).at(-1)!.entry.uuid).toBe(uuidOf(7))
})

it('leaves an engine that has read nothing at the start of the log', async () => {
  mark(2, 'claude-opus-5-6')
  const switching = await plan()
  switching.segment.syncedTo = 0
  const manifest = commitSwitch(switching)
  expect(manifest.segments[manifest.active]!.syncedTo).toBe(0)
})

it('never splits a row when a repair moved the rows after the mark was made', async () => {
  const entry = mark(6, 'claude-opus-5-6')
  // The resume repair removed row 1: the mark now points into the middle of a row.
  fs.writeFileSync(
    native,
    rows
      .filter((_, i) => i !== 1)
      .join('')
      .replace('text 4', 'text 4 and more'),
  )
  const switching = await plan()
  commitSwitch(switching)
  const uuids = readLogEntries(unifiedLogPath(switching.ref)).map((item) => item.entry.uuid)
  for (const i of [0, 2, 3, 4, 5, 6, 7]) expect(uuids).toContain(uuidOf(i))
  expect(uuids.filter((id) => id === entry.uuid)).toHaveLength(1)
})

it('gives an engine everything since it left when the log was rewritten under its position', async () => {
  const first = await plan()
  const manifest = commitSwitch(first)
  const log = unifiedLogPath(first.ref)
  const later = (n: number): string => row(n).replace(nativeId, 'codex-thread').replace('text', 'from codex')
  fs.appendFileSync(log, later(8) + later(9))
  const claude = manifest.segments[0]!
  // Claude was brought up to row 8; then a hook removed two rows from the log.
  claude.syncedTo = fs.statSync(log).size - Buffer.byteLength(later(9))
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace(rows[2]!, '').replace(rows[3]!, ''))
  const given: string[] = []
  const back = await planSwitch({
    manifest,
    sessionsDir: path.join(tmp, 'sessions'),
    from: { engine: 'codex', nativeId: 'codex-thread', settingsDir: first.segment.settingsDir, model: 'gpt-5.4' },
    target: { engine: 'claude', model: 'claude-opus-5-6' },
    driver: {
      continuation: {
        sync: async (_target, items) => {
          given.push(...items.flatMap(({ entry }) => (entry.uuid ? [entry.uuid] : [])))
          return { kind: 'delivered' }
        },
      },
    } as Parameters<typeof planSwitch>[0]['driver'],
  })
  expect(back!.continuation).toMatchObject({ session: 'resume', delivery: 'native' })
  expect(given).toEqual(expect.arrayContaining([uuidOfText(later(8)), uuidOfText(later(9))]))
  expect(readLogEntries(log, manifest.segments[0]!.syncedTo)).toEqual([])
})
