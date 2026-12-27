import 'reflect-metadata'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { branchView } from '@kamin/bridge-client/transcript'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { claudeContinuation } from '../pty/claude-journal'
import { syncConversation } from '../pty/conversation-sync'
import { activeRows } from './active-history'
import { unifiedLogPath } from './conversation-ref'
import { readLogEntries } from './log-read'
import { allRows } from './log-rows'
import { loadManifest, resetManifestCacheForTests, saveManifest, type ConversationManifest } from './manifest'
import { slugDirOf, transcriptPathOf } from './native-paths'
import { startSegmentPump } from './running-segment'
import { planSwitch } from './switch-plan'
import { UnifiedLog } from './unified-log'

const sync = vi.hoisted(() => vi.fn(async () => ({ kind: 'delivered' })))
vi.mock('../pty/engine-drivers', () => ({ engineDriver: () => ({ continuation: { sync } }) }))
vi.mock('../logging/lifecycle', () => ({ lifecycleLog: vi.fn() }))
const roots: string[] = []
afterEach(() => {
  sync.mockClear()
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function turn(parentUuid: string | null, name: string) {
  const row = (role: 'user' | 'assistant', parent: string | null) =>
    ({
      type: role,
      uuid: randomUUID(),
      parentUuid: parent,
      message: { role, content: role + '-' + name },
    }) as JsonlEntry
  const question = row('user', parentUuid)
  return [question, row('assistant', question.uuid)] as const
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-ctx-'))
  const ref = { id: randomUUID(), dir }
  const file = unifiedLogPath(ref)
  const session = (engine: 'codex' | 'claude') => {
    const settingsDir = path.join(dir, engine)
    const nativeId = randomUUID()
    const native = transcriptPathOf(settingsDir, nativeId)
    fs.mkdirSync(path.dirname(native), { recursive: true })
    roots.push(slugDirOf(settingsDir))
    return {
      engine,
      nativeId,
      settingsDir,
      startedAt: new Date().toISOString(),
      model: null,
      pump: { file: native, pos: 0 },
    }
  }
  roots.push(dir, slugDirOf(dir))
  const target = session('claude')
  const from = session('codex')
  const log = UnifiedLog.of(file)
  const a = turn(null, 'A')
  log.append(a)
  const logStart = log.size()
  log.appendSwitchMarker({ ...from, label: 'B' }, ref.id)
  const b = turn(a[1].uuid, 'B')
  log.append(b)
  const manifest: ConversationManifest = {
    version: 1,
    ...ref,
    createdAt: from.startedAt,
    active: 1,
    segments: [
      { ...target, syncedTo: logStart },
      { ...from, logStart },
    ],
  }
  return { manifest, from, target, file, log, a, b }
}

it('honours an explicit return to a point earlier than the local tail', async () => {
  const { manifest, target, log, a, b, file } = setup()
  const logStart = log.size()
  const marker = log.appendSwitchMarker({ ...target, label: 'return' }, manifest.id)
  const native = target.pump.file
  const send = (rows: readonly JsonlEntry[]) =>
    fs.appendFileSync(native, rows.map((row) => JSON.stringify(row) + '\n').join(''))
  send([...a, ...b])
  manifest.active = 2
  manifest.segments.push({
    ...target,
    logStart,
    pump: { file: native, pos: fs.statSync(native).size },
    join: { native: b[1].uuid, shared: marker.uuid },
  })
  saveManifest(manifest)
  send(turn(b[1].uuid, 'C'))
  startSegmentPump(manifest)!.stop(true)
  await allRows(activeRows(file))
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  send(turn(a[1].uuid, 'instead'))
  startSegmentPump(manifest)!.stop(true)
  const active = await allRows(activeRows(file))
  expect(active.filter(({ entry }) => entry.type === 'user').map(({ entry }) => entry.message?.content)).toEqual([
    'user-A',
    'user-instead',
  ])
  expect(readLogEntries(file).at(-2)?.entry.parentUuid).toBe(a[1].uuid)
})

it.each(['legacy', 'missing cursor', 'fork'] as const)(
  'keeps the local continuation and rewinds only its children in a %s',
  (mode) => {
    const { manifest, target, log, a, b, file } = setup()
    const logStart = log.size()
    const marker = randomUUID()
    const renamed = randomUUID()
    log.append([
      {
        type: 'system',
        subtype: 'engine_switch',
        uuid: renamed,
        bridgeForkUuid: marker,
        parentUuid: b[1].uuid,
      } as JsonlEntry,
    ])
    const native = target.pump.file
    const send = (rows: readonly JsonlEntry[]) =>
      fs.appendFileSync(native, rows.map((r) => JSON.stringify(r) + '\n').join(''))
    send(a)
    manifest.active = 2
    manifest.segments.push({
      ...target,
      logStart,
      pump: { file: native, pos: mode === 'missing cursor' ? 0 : fs.statSync(native).size },
      ...(mode === 'fork' ? { join: { native: a[1].uuid, shared: marker } } : {}),
    })
    saveManifest(manifest)
    const c = turn(a[1].uuid, 'C')
    send(c)
    startSegmentPump(manifest)!.stop(true)
    UnifiedLog.resetForTests()
    resetManifestCacheForTests()
    send(turn(a[1].uuid, 'replacement'))
    startSegmentPump(manifest)!.stop(true)
    const rows = readLogEntries(file).map(({ entry }) => entry)
    expect(branchView(rows).abandoned).toEqual(new Set(c.map((r) => r.uuid)))
    expect(rows.at(-2)?.parentUuid).toBe(renamed)
  },
)

it.each(['block', 'native'] as const)(
  'drops an already synced session after a rewind and seeds only active turns via %s',
  async (mode) => {
    const { manifest, target, from, log, a, file } = setup()
    saveManifest(manifest)
    await syncConversation(manifest)
    expect(sync).toHaveBeenCalledOnce()
    expect(manifest.segments[0]!.syncedTo).toBe(log.size())
    log.append(turn(a[1].uuid, 'replacement'))
    await syncConversation(manifest)
    expect(sync).toHaveBeenCalledOnce()
    resetManifestCacheForTests()
    UnifiedLog.resetForTests()
    const plan = (await planSwitch({
      manifest: loadManifest(manifest.dir),
      sessionsDir: manifest.dir,
      from,
      target,
      ...(mode === 'native' ? { driver: { continuation: claudeContinuation } } : {}),
    }))!
    roots.push(slugDirOf(plan.segment.settingsDir))
    expect(plan.continuation.session).toBe('fresh')
    expect(plan.continuation.delivery).toBe(mode)
    const text = mode === 'native' ? fs.readFileSync(plan.segment.pump.file!, 'utf8') : plan.segment.pendingContext
    expect(text).toContain('user-A')
    expect(text).toContain('user-replacement')
    expect(text).not.toContain('user-B')
    expect(text).not.toContain('assistant-B')
    expect(readLogEntries(file)).toHaveLength(7)
  },
)
