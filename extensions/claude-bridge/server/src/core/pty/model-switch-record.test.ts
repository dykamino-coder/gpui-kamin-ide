import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const holder = vi.hoisted(() => ({
  dataDir: '',
  codexBinding: null as null | { transcriptPath: string; appendSwitchMarker: (m: unknown) => void },
  syncOpen: vi.fn(),
  scheduled: [] as string[],
}))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))
vi.mock('../conversation/media', () => ({ nativeMedia: async (items: readonly LogItem[]) => items }))
vi.mock('./conversation-sync', () => ({
  scheduleConversationSync: (ref: { id: string }) => holder.scheduled.push(ref.id),
}))
vi.mock('./codex-bindings', () => ({ codexBinding: () => holder.codexBinding }))
vi.mock('./engine-drivers', async () => {
  // Each engine's own recording, with the continuation under test.
  const { claudeModelSwitch } = await import('./claude-model-switch')
  const { codexModelSwitch } = await import('./codex-model-switch')
  const { antigravityModelSwitch } = await import('./antigravity-model-switch')
  return {
    engineDriver: (id: 'claude' | 'codex' | 'antigravity') => {
      if (id === 'codex') return { continuation: { syncOpen: holder.syncOpen }, modelSwitch: codexModelSwitch }
      if (id === 'antigravity') return { continuation: antigravityContinuation, modelSwitch: antigravityModelSwitch }
      return { continuation: claudeContinuation, modelSwitch: claudeModelSwitch }
    },
  }
})

import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { wire } from '../../../test-support/native-format-map/protobuf'
import { antigravityContinuation } from './antigravity-journal'
import { antigravityDatabase } from './antigravity-database'
import { claudeContinuation } from './claude-journal'
import { AntigravityTranscript } from './antigravity-transcript'
import {
  noteLiveModelSwitch,
  peekModelSwitchNote,
  recordInPlaceModelSwitch,
  recordRestartModelSwitch,
} from './model-switch-record'
import type { PtySession } from '../types/pty'
import { nativeTranscriptPath, slugDirOf } from '../conversation/native-paths'
import { createSingleEngineSwitchMerger } from '../conversation/switch-record'
import { seedUnifiedLog } from '../conversation/switched-log'
import { UnifiedLog } from '../conversation/unified-log'
import { readLogEntries, type LogItem } from '../conversation/log-read'

let tmp = ''
let envBefore: { HOME?: string; USERPROFILE?: string } = {}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-model-switch-'))
  holder.dataDir = path.join(tmp, 'data')
  holder.codexBinding = null
  holder.syncOpen.mockReset()
  holder.scheduled = []
  envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = tmp
  process.env.USERPROFILE = tmp
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', tmp)
})

afterEach(() => {
  vi.unstubAllEnvs()
  UnifiedLog.resetForTests()
  for (const k of ['HOME', 'USERPROFILE'] as const) {
    if (envBefore[k] === undefined) delete process.env[k]
    else process.env[k] = envBefore[k]
  }
  fs.rmSync(tmp, { recursive: true, force: true })
})

const ts = (m: number) => `2026-12-05T11:${String(m).padStart(2, '0')}:00.000Z`

function row(uuid: string, role: 'user' | 'assistant', text: string, extra: Record<string, unknown> = {}): JsonlEntry {
  return {
    type: role,
    uuid,
    parentUuid: null,
    timestamp: ts(1),
    message: { role, content: text },
    ...extra,
  } as JsonlEntry
}

function readAgyStepTexts(nativeId: string): string[] {
  const db = new Database(antigravityDatabase(nativeId)!, { readonly: true })
  try {
    const rows = db.prepare('SELECT step_type, step_payload FROM steps ORDER BY idx').all() as Array<{
      step_type: number
      step_payload: Buffer
    }>
    return rows.map((r) => {
      const body = wire(r.step_payload).find((f) => f.number === (r.step_type === 14 ? 19 : 20))?.value as
        Buffer | undefined
      const text = body ? wire(body).find((f) => f.number === (r.step_type === 14 ? 2 : 1))?.value : undefined
      return Buffer.isBuffer(text) ? text.toString('utf8') : ''
    })
  } finally {
    db.close()
  }
}

describe('in-engine model switches across Claude, Codex and Antigravity', () => {
  it('Claude single-engine in-place switch writes sidecar, emits chat row, queues live note, and merges into unified log', async () => {
    const settingsDir = path.join(tmp, 's-claude')
    const nativeId = '00000000-0000-4000-8000-0000000000cc'
    const nativeFile = nativeTranscriptPath({ settingsDir, nativeId })!
    fs.mkdirSync(path.dirname(nativeFile), { recursive: true })
    const u1 = row('u1', 'user', 'Start on sonnet', { sessionId: nativeId })
    const a1 = row('a1', 'assistant', 'Sonnet reply', { sessionId: nativeId })
    const u2 = row('u2', 'user', 'Follow up on opus', { sessionId: nativeId })
    fs.writeFileSync(nativeFile, `${JSON.stringify(u1)}\n${JSON.stringify(a1)}\n`)

    const sent: string[] = []
    const session = {
      id: 'pty-claude',
      engine: 'claude',
      cliConversationId: nativeId,
      settingsDir,
      ws: { readyState: 1, bufferedAmount: 0, send: (data: string) => sent.push(data) },
    } as unknown as PtySession

    await recordInPlaceModelSwitch(session, 'claude-sonnet-4-6', 'claude-opus-4-6')
    fs.appendFileSync(nativeFile, `${JSON.stringify(u2)}\n`)

    // Live UI received the switch row immediately without mutating Claude's native JSONL.
    expect(readLogEntries(nativeFile).map((i) => i.entry.uuid)).toEqual(['u1', 'a1', 'u2'])
    const frame = JSON.parse(sent[0]!) as {
      type: string
      entries: Array<{ subtype: string; content: string; fromModel: string; model: string }>
    }
    expect(frame.type).toBe('jsonl:entries')
    expect(frame.entries[0]).toMatchObject({
      subtype: 'engine_switch',
      fromModel: 'claude-sonnet-4-6',
      model: 'claude-opus-4-6',
      content: '→ claude-opus-4-6',
    })

    // Live Claude model sees the synthetic switch note on its next non-command turn.
    expect(peekModelSwitchNote(session, '/status')).toBeNull()
    const note = peekModelSwitchNote(session, 'Next prompt')
    expect(note?.text).toContain('Model switched from Claude (claude-sonnet-4-6) to Claude (claude-opus-4-6)')
    note?.accepted()
    expect(peekModelSwitchNote(session, 'After')).toBeNull()

    // Replay and first cross-engine seed both merge the sidecar in chronological order.
    const replayed = createSingleEngineSwitchMerger().merge(nativeFile, [u1, a1, u2])
    expect(replayed.map((e) => (e as { subtype?: string }).subtype ?? e.uuid)).toEqual([
      'u1',
      'a1',
      'engine_switch',
      'u2',
    ])

    const unified = path.join(tmp, 'unified.jsonl')
    expect(seedUnifiedLog(unified, nativeFile)).not.toEqual([])
    expect(readLogEntries(unified).map((i) => (i.entry as { subtype?: string }).subtype ?? i.entry.uuid)).toEqual([
      'u1',
      'a1',
      'engine_switch',
      'u2',
    ])
  })

  it('Codex single-engine in-place switch appends transcript marker and injects native item', async () => {
    const transcriptPath = path.join(tmp, 'codex.jsonl')
    const appended: unknown[] = []
    holder.codexBinding = { transcriptPath, appendSwitchMarker: (m) => appended.push(m) }
    holder.syncOpen.mockResolvedValue({ kind: 'delivered' })
    const session = {
      id: 'pty-codex',
      engine: 'codex',
      cliConversationId: 'thread-1',
      settingsDir: path.join(tmp, 's-codex'),
    } as unknown as PtySession

    await recordInPlaceModelSwitch(session, 'gpt-5.3', 'gpt-5.4')
    expect(appended).toHaveLength(1)
    expect(appended[0]).toMatchObject({
      subtype: 'engine_switch',
      fromEngine: 'codex',
      fromModel: 'gpt-5.3',
      engine: 'codex',
      model: 'gpt-5.4',
      content: '→ gpt-5.4',
    })
    expect(holder.syncOpen).toHaveBeenCalledTimes(1)
    expect(peekModelSwitchNote(session, 'Next')).toBeNull()
  })

  it('Antigravity single-engine restart model switch writes divider (surviving cursor reload) and native SQLite step', async () => {
    const settingsDir = path.join(tmp, 's-agy')
    const seeded = await antigravityContinuation.seed!(
      { engine: 'antigravity', model: 'gemini-4-carbon-medium', settingsDir },
      [{ entry: row('u1', 'user', 'Hello agy'), offset: 0, end: 10 }],
      { conversationId: 'agy-single', log: '' },
    )
    if (seeded.kind !== 'seeded') throw new Error('seed failed')
    const nativeId = seeded.nativeId

    const agyInput = path.join(tmp, 'agy-raw.jsonl')
    const agyOut = path.join(slugDirOf(settingsDir), `${nativeId}.jsonl`)
    fs.writeFileSync(
      agyInput,
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: ts(1), content: 'Hello agy' })}\n`,
    )
    const proj = new AntigravityTranscript(agyInput, agyOut, nativeId, () => {})
    proj.drain()

    const session = {
      id: 'pty-agy',
      engine: 'antigravity',
      cliConversationId: nativeId,
      settingsDir,
    } as unknown as PtySession
    const undo = await recordRestartModelSwitch(session, 'gemini-4-carbon-medium', 'gemini-4-neon-high')

    const reloaded = new AntigravityTranscript(agyInput, agyOut, nativeId, () => {})
    reloaded.drain()
    const marker = readLogEntries(agyOut).find(
      (i) => (i.entry as { subtype?: string }).subtype === 'engine_switch',
    )?.entry
    expect(marker).toMatchObject({
      fromModel: 'gemini-4-carbon-medium',
      model: 'gemini-4-neon-high',
      content: '→ Gemini 4 Neon',
    })
    expect(readAgyStepTexts(nativeId).at(-1)).toContain(
      'Model switched from Antigravity (gemini-4-carbon-medium) to Antigravity (gemini-4-neon-high)',
    )
    undo()
    expect(readLogEntries(agyOut).some((i) => (i.entry as { subtype?: string }).subtype === 'engine_switch')).toBe(
      false,
    )
  })

  it('queues multiple consecutive in-place switches in order until consumed', () => {
    const s = { id: 'pty-multi' } as PtySession
    noteLiveModelSwitch(s, 'switch-1')
    noteLiveModelSwitch(s, 'switch-2')
    const note = peekModelSwitchNote(s, 'hello')!
    expect(note.text).toContain('switch-1\nswitch-2')
    note.accepted()
    expect(peekModelSwitchNote(s, 'again')).toBeNull()
  })
})

it.each(['unified', 'sidecar'])('refuses a restart with an unknown %s rollback position', async (kind) => {
  const { unifiedLogPath } = await import('../conversation/conversation-ref')
  const { singleEngineSwitchesPath } = await import('../conversation/switch-record')
  const ref = { id: 'example', dir: tmp }
  const native = nativeTranscriptPath({ settingsDir: tmp, nativeId: ref.id })!
  fs.mkdirSync(path.dirname(native), { recursive: true })
  fs.writeFileSync(native, JSON.stringify(row('a', 'user', 'before')) + '\n')
  const file = kind === 'unified' ? unifiedLogPath(ref) : singleEngineSwitchesPath(native)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(row('b', 'user', 'before')) + '\n')
  const before = fs.readFileSync(file)
  const session = {
    engine: 'claude',
    settingsDir: tmp,
    cliConversationId: ref.id,
    conversation: kind === 'unified' ? ref : undefined,
  } as PtySession
  const stat = fs.statSync
  const spy = vi.spyOn(fs, 'statSync').mockImplementation(
    new Proxy(stat, {
      apply(target, self, args) {
        if (String(args[0]) === file) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return Reflect.apply(target, self, args)
      },
    }),
  )
  try {
    await expect(recordRestartModelSwitch(session, 'old', 'new')).rejects.toThrow('EIO')
    expect(fs.readFileSync(file)).toEqual(before)
  } finally {
    spy.mockRestore()
  }
})
