import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { nativeDeltaRows } from './native-segments'
import { allRows } from './log-rows'
import { wholeTurns } from './whole-turns'
import { commitSwitch } from './switch-commit'
import { planSwitch } from './switch-plan'
import { unifiedLogPath } from './conversation-ref'
import { loadManifest, saveManifest, type ConversationManifest } from './manifest'
import { portableTurns } from './portable-turns'
import {
  appendSingleEngineSwitch,
  buildSwitchEntry,
  createSingleEngineSwitchMerger,
  singleEngineSwitchesPath,
} from './switch-record'
import { seedUnifiedLog } from './switched-log'
import { UnifiedLog } from './unified-log'
import { readLogEntries, wholeLinesEnd } from './log-read'
import { slugDirOf } from './native-paths'
import { antigravityContinuation } from '../pty/antigravity-journal'
import { antigravityDatabase } from '../pty/antigravity-database'
import { readHeldNotices } from '../pty/claude-held-notices'
import { codexContinuation } from '../pty/codex-continuation'
import { appendMultiEngineSwitch, recordRestartModelSwitch } from '../pty/model-switch-record'
import {
  forgetLiveModelSwitch,
  noteLiveModelSwitch,
  peekModelSwitchNote,
  resetModelSwitchNoteCacheForTests,
} from '../pty/model-switch-note'
import { shouldEmitInitialConsoleHistory } from '../pty/codex-console-history'
import type { PtySession } from '../types/pty'

let tmp = ''
let prevHome: string | undefined
let prevUserProfile: string | undefined
let prevDataDir: string | undefined

const userEntry = (uuid: string, text: string, ts: string, sid = 's1'): JsonlEntry =>
  ({
    type: 'user',
    uuid,
    parentUuid: null,
    sessionId: sid,
    timestamp: ts,
    message: { role: 'user', content: text },
  }) as JsonlEntry

const asstEntry = (uuid: string, content: unknown, ts: string, sid = 's1', model = 'claude-opus-4-6'): JsonlEntry =>
  ({
    type: 'assistant',
    uuid,
    parentUuid: null,
    sessionId: sid,
    timestamp: ts,
    message: { role: 'assistant', model, content },
  }) as JsonlEntry

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-review-'))
  prevHome = process.env.HOME
  prevUserProfile = process.env.USERPROFILE
  prevDataDir = process.env.CLAUDE_BRIDGE_DATA_DIR
  process.env.HOME = tmp
  process.env.USERPROFILE = tmp
  process.env.CLAUDE_BRIDGE_DATA_DIR = path.join(tmp, 'data')
})

afterEach(() => {
  vi.restoreAllMocks()
  if (prevHome === undefined) delete process.env.HOME
  else process.env.HOME = prevHome
  if (prevUserProfile === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = prevUserProfile
  if (prevDataDir === undefined) delete process.env.CLAUDE_BRIDGE_DATA_DIR
  else process.env.CLAUDE_BRIDGE_DATA_DIR = prevDataDir
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('review fixes for feat/bridge-switch-record-in-history', () => {
  it('2: appendMultiEngineSwitch updates ownRanges and syncedTo so returning to Codex skips the marker', async () => {
    const convDir = path.join(tmp, 'conv-2')
    fs.mkdirSync(convDir, { recursive: true })
    const logFile = unifiedLogPath({ id: 'conv-2', dir: convDir })
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    fs.writeFileSync(logFile, `${JSON.stringify(userEntry('u1', 'hi', '2026-12-06T10:00:00Z', 'codex-1'))}\n`)
    const log = UnifiedLog.of(logFile)
    const initialSize = log.size()
    const manifest: ConversationManifest = {
      version: 1,
      id: 'conv-2',
      dir: convDir,
      createdAt: '2026-12-06T10:00:00Z',
      segments: [
        {
          engine: 'codex',
          nativeId: 'codex-1',
          settingsDir: path.join(tmp, 'codex-dir'),
          model: 'gpt-5.3',
          startedAt: '2026-12-06T10:00:00Z',
          pump: { file: null, pos: 0 },
          logStart: 0,
          syncedTo: initialSize,
          ownRanges: [{ from: 0, to: initialSize }],
        },
      ],
      active: 0,
    }
    saveManifest(manifest)
    vi.spyOn(codexContinuation, 'syncOpen').mockResolvedValue({ kind: 'delivered' })
    const session = {
      engine: 'codex',
      cliConversationId: 'codex-1',
      settingsDir: manifest.segments[0]!.settingsDir,
      conversation: { id: 'conv-2', dir: convDir },
    } as unknown as PtySession

    const { marker, delivered } = await appendMultiEngineSwitch(session, 'codex', 'gpt-5.3', 'gpt-5.4', 'syncOpen')
    expect(delivered).toBe(true)
    const updated = loadManifest(convDir)!
    expect(updated.segments[0]!.syncedTo).toBe(log.size())
    expect(updated.segments[0]!.ownRanges).toEqual([{ from: 0, to: log.size() }])
    // Later return to Codex reads from syncedTo (and filters ownRanges): marker is not re-sent.
    const target = { engine: 'codex', nativeId: 'codex-1', settingsDir: manifest.segments[0]!.settingsDir } as const
    const delta = await allRows(nativeDeltaRows(logFile, 0, log.size(), updated, target))
    expect(delta.some((i) => i.entry.uuid === marker.uuid)).toBe(false)
  })

  it('3: Claude restart holds the switch notice for the next message and undo takes it back', async () => {
    const settingsDir = path.join(tmp, 'claude-single')
    const nativeId = '11111111-1111-4111-8111-111111111111'
    const nativeFile = path.join(slugDirOf(settingsDir), `${nativeId}.jsonl`)
    fs.mkdirSync(path.dirname(nativeFile), { recursive: true })
    fs.writeFileSync(
      nativeFile,
      `${JSON.stringify(userEntry('00000000-0000-4000-8000-000000000001', 'Hello', '2026-12-06T10:00:00Z', nativeId))}\n`,
    )
    const beforeNativeSize = fs.statSync(nativeFile).size
    const session = { engine: 'claude', cliConversationId: nativeId, settingsDir } as unknown as PtySession

    const undo = await recordRestartModelSwitch(session, 'claude-sonnet-4-6', 'claude-opus-4-6')
    expect(readLogEntries(nativeFile)).toHaveLength(1)
    expect(readHeldNotices(nativeFile).map((n) => n.content)).toEqual([expect.stringContaining('Model switched')])
    expect(fs.statSync(singleEngineSwitchesPath(nativeFile)).size).toBeGreaterThan(0)

    undo()
    expect(fs.statSync(nativeFile).size).toBe(beforeNativeSize)
    expect(readHeldNotices(nativeFile)).toEqual([])
    expect(fs.existsSync(singleEngineSwitchesPath(nativeFile))).toBe(false)
  })

  it('3b: Antigravity restart undo removes imported switch step from SQLite', async () => {
    const nativeId = '22222222-2222-4222-8222-222222222222'
    const settingsDir = path.join(tmp, 'agy-single')
    const logFile = path.join(tmp, 'seed.jsonl')
    fs.writeFileSync(logFile, `${JSON.stringify(userEntry('u1', 'hi', '2026-12-06T10:00:00Z'))}\n`)
    const seeded = await antigravityContinuation.seed!(
      { engine: 'antigravity', settingsDir, model: 'gemini-3-pro' },
      readLogEntries(logFile),
      { conversationId: nativeId, log: logFile },
    )
    if (seeded.kind !== 'seeded') throw new Error('expected seeded')
    const agyId = seeded.nativeId
    const dbFile = antigravityDatabase(agyId)!
    const countSteps = () => {
      const db = new Database(dbFile, { readonly: true })
      try {
        return (db.prepare('SELECT COUNT(*) AS n FROM steps').get() as { n: number }).n
      } finally {
        db.close()
      }
    }
    const beforeCount = countSteps()
    const syncSpy = vi.spyOn(antigravityContinuation, 'sync')
    const session = { engine: 'antigravity', cliConversationId: agyId, settingsDir } as unknown as PtySession
    const undo = await recordRestartModelSwitch(session, 'gemini-3-pro', 'gemini-4-neon-high')
    expect(syncSpy).toHaveBeenCalledTimes(1)
    expect(await syncSpy.mock.results[0]?.value).toEqual({ kind: 'delivered' })
    expect(countSteps()).toBe(beforeCount + 1)
    undo()
    expect(countSteps()).toBe(beforeCount)
  })

  it('4: multi-batch replay places anchored switch once in its batch, never on other batches', () => {
    const nativeFile = path.join(tmp, 'replay.jsonl')
    const all: JsonlEntry[] = Array.from({ length: 450 }, (_, i) =>
      userEntry(
        `u-${i}`,
        `msg ${i}`,
        `2026-12-06T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
      ),
    )
    const sw = buildSwitchEntry({
      from: { engine: 'claude', model: 'claude-sonnet-4-6' },
      to: { engine: 'claude', model: 'claude-opus-4-6', label: 'claude-opus-4-6' },
      sessionId: 's1',
      parentUuid: 'u-250',
      timestamp: '2026-12-06T10:04:11Z',
    })
    appendSingleEngineSwitch(nativeFile, 1000, sw)
    const merger = createSingleEngineSwitchMerger()
    const b1 = merger.merge(nativeFile, all.slice(0, 200))
    const b2 = merger.merge(nativeFile, all.slice(200, 400))
    const b3 = merger.merge(nativeFile, all.slice(400))
    expect(b1.filter((e) => e.uuid === sw.uuid)).toHaveLength(0)
    expect(b2.filter((e) => e.uuid === sw.uuid)).toHaveLength(1)
    expect(b2[b2.findIndex((e) => e.uuid === 'u-250') + 1]!.uuid).toBe(sw.uuid)
    expect(b3.filter((e) => e.uuid === sw.uuid)).toHaveLength(0)
  })

  it('5: staged interrupted transcript preserves native sidecar switches in seed, handoff and syncedTo', async () => {
    const settingsDir = path.join(tmp, 'from-claude')
    const nativeId = '33333333-3333-4333-8333-333333333333'
    const nativeFile = path.join(slugDirOf(settingsDir), `${nativeId}.jsonl`)
    fs.mkdirSync(path.dirname(nativeFile), { recursive: true })
    const line1 = `${JSON.stringify(userEntry('u1', 'first', '2026-12-06T10:00:00Z', nativeId))}\n`
    fs.writeFileSync(nativeFile, line1)
    const sw = buildSwitchEntry({
      from: { engine: 'claude', model: 'claude-sonnet-4-6' },
      to: { engine: 'claude', model: 'claude-opus-4-6', label: 'claude-opus-4-6' },
      sessionId: nativeId,
      parentUuid: 'u1',
    })
    appendSingleEngineSwitch(nativeFile, Buffer.byteLength(line1), sw)
    const stagedFile = path.join(tmp, 'interrupted.jsonl')
    const line2 = `${JSON.stringify(asstEntry('a1', [{ type: 'text', text: 'partial' }], '2026-12-06T10:01:00Z', nativeId))}\n`
    fs.writeFileSync(stagedFile, line1 + line2)

    const plan = await planSwitch({
      manifest: null,
      sessionsDir: path.join(tmp, 'sessions'),
      from: {
        engine: 'claude',
        nativeId,
        settingsDir,
        model: 'claude-opus-4-6',
        transcript: { file: stagedFile, nativeEnd: Buffer.byteLength(line1) },
      },
      target: { engine: 'codex', model: 'gpt-5.4' },
    })
    expect(plan).not.toBeNull()
    expect(plan!.segment.pendingContext).toContain(
      'Model switched from Claude (claude-sonnet-4-6) to Claude (claude-opus-4-6)',
    )
    const manifest = commitSwitch(plan!)
    const seeded = readLogEntries(unifiedLogPath(plan!.ref)).map((i) => i.entry)
    expect(seeded.some((e) => e.uuid === sw.uuid)).toBe(true)
    const expectedExtra = Buffer.byteLength(`${JSON.stringify(sw)}\n`)
    expect(manifest.segments[0]!.syncedTo).toBe(Buffer.byteLength(line1) + expectedExtra)
  })

  it('closes the source transcript if the staged journal cannot be opened', () => {
    const src = path.join(tmp, 'source.jsonl')
    const dst = path.join(tmp, 'target.jsonl')
    fs.writeFileSync(src, '')
    appendSingleEngineSwitch(
      src,
      0,
      buildSwitchEntry({
        from: { engine: 'claude', model: 'sonnet' },
        to: { engine: 'claude', model: 'opus', label: 'opus' },
        sessionId: 's1',
      }),
    )
    const open = fs.openSync
    const failure = new Error('cannot open staged output')
    let sourceFd: number | undefined
    const spy = vi.spyOn(fs, 'openSync').mockImplementation((name, flags, mode) => {
      if (flags === 'w') throw failure
      const fd = open(name, flags, mode)
      if (name === src) sourceFd = fd
      return fd
    })
    try {
      expect(() => seedUnifiedLog(dst, src)).toThrow(failure)
      expect(sourceFd).toBeDefined()
      expect(() => fs.fstatSync(sourceFd!)).toThrow(expect.objectContaining({ code: 'EBADF' }))
      expect(fs.existsSync(dst)).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('6: seedUnifiedLog streams >128KB transcripts with sidecar switches and drops torn tail', () => {
    const src = path.join(tmp, 'big.jsonl')
    const dst = path.join(tmp, 'seeded.jsonl')
    const pad = 'x'.repeat(2048)
    let raw = ''
    let splitByte = 0
    for (let i = 0; i < 80; i++) {
      const line = `${JSON.stringify(userEntry(`u-${i}`, `${i}:${pad}`, '2026-12-06T10:00:00Z'))}\n`
      raw += line
      if (i === 40) splitByte = Buffer.byteLength(raw)
    }
    fs.writeFileSync(src, `${raw}{"torn":true`)
    const sw = buildSwitchEntry({
      from: { engine: 'claude', model: 'sonnet' },
      to: { engine: 'claude', model: 'opus', label: 'opus' },
      sessionId: 's1',
    })
    appendSingleEngineSwitch(src, splitByte, sw)
    const inserted = seedUnifiedLog(dst, src)
    expect(inserted).toEqual([{ at: splitByte, bytes: Buffer.byteLength(`${JSON.stringify(sw)}\n`) }])
    expect(wholeLinesEnd(dst)).toBe(fs.statSync(dst).size)
    const entries = readLogEntries(dst).map((i) => i.entry)
    expect(entries).toHaveLength(81)
    expect(entries[41]!.uuid).toBe(sw.uuid)
  })

  it('7: pending model-switch notes cache in memory (no per-message disk read) and survive restart', () => {
    resetModelSwitchNoteCacheForTests()
    const readSpy = vi.spyOn(fs, 'readFileSync')
    const s1 = { cliConversationId: 'conv-7' } as unknown as PtySession
    noteLiveModelSwitch(s1, '[Bridge system note: switched to opus]')
    const readsAfterWrite = readSpy.mock.calls.filter((c) => String(c[0]).endsWith('model-switch-notes.json')).length
    expect(readsAfterWrite).toBe(1)
    // Repeated peeks on live sessions hit memory only (0 extra disk reads).
    expect(peekModelSwitchNote(s1, 'msg 1')?.text).toContain('switched to opus')
    expect(peekModelSwitchNote(s1, 'msg 2')?.text).toContain('switched to opus')
    expect(peekModelSwitchNote({ cliConversationId: 'other' } as unknown as PtySession, 'msg 3')).toBeNull()
    const readsAfterPeeks = readSpy.mock.calls.filter((c) => String(c[0]).endsWith('model-switch-notes.json')).length
    expect(readsAfterPeeks).toBe(1)
    // Simulate server restart: drop in-memory cache + create new PtySession with same conversationId.
    resetModelSwitchNoteCacheForTests()
    const s2 = { cliConversationId: 'conv-7' } as unknown as PtySession
    const peeked = peekModelSwitchNote(s2, 'next user prompt')
    expect(peeked?.text).toContain('switched to opus')
    peeked!.accepted()
    expect(peekModelSwitchNote(s2, 'another prompt')).toBeNull()
    forgetLiveModelSwitch(s2)
  })

  it('8: portableTurns keeps assistant text verbatim without few-shot prefix', () => {
    const turns = portableTurns(
      [
        { entry: userEntry('u1', 'hi', '2026-12-06T10:00:00Z'), offset: 0, end: 10 },
        {
          entry: asstEntry('a1', [{ type: 'text', text: 'Exact reply.' }], '2026-12-06T10:00:01Z'),
          offset: 10,
          end: 20,
        },
      ],
      'codex',
    )
    expect(turns[1]!.content).toEqual([{ type: 'text', text: 'Exact reply.' }])
  })

  it('9: shouldEmitInitialConsoleHistory suppresses duplicate emit on deferTranscript + resume', () => {
    expect(
      shouldEmitInitialConsoleHistory({ hasConversation: true, deferTranscript: true, resumedSameThread: true }),
    ).toBe(false)
    expect(
      shouldEmitInitialConsoleHistory({ hasConversation: true, deferTranscript: false, resumedSameThread: true }),
    ).toBe(true)
    expect(
      shouldEmitInitialConsoleHistory({ hasConversation: false, deferTranscript: false, resumedSameThread: true }),
    ).toBe(true)
  })

  it('10: wholeTurns does not close pending tool_use on in-engine model switch', () => {
    const u1 = { entry: userEntry('u1', 'run tool', '2026-12-06T10:00:00Z'), offset: 0, end: 10 }
    const call = {
      entry: asstEntry('a1', [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }], '2026-12-06T10:00:01Z'),
      offset: 10,
      end: 20,
    }
    const modelSwitch = {
      entry: buildSwitchEntry({
        from: { engine: 'claude', model: 'claude-sonnet-4-6' },
        to: { engine: 'claude', model: 'claude-opus-4-6', label: 'claude-opus-4-6' },
        sessionId: 's1',
      }),
      offset: 20,
      end: 30,
    }
    const result = {
      entry: {
        ...userEntry('u2', '', '2026-12-06T10:00:02Z'),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
      } as JsonlEntry,
      offset: 30,
      end: 40,
    }
    // Mid-turn model switch leaves t1 pending, so wholeTurns cuts before call.
    expect(wholeTurns([u1, call, modelSwitch])).toEqual([u1])
    // Once tool_result arrives, the full turn is included.
    expect(wholeTurns([u1, call, modelSwitch, result])).toEqual([u1, call, modelSwitch, result])
    // Cross-engine switch still closes pending tool calls from the departed engine.
    const engineSwitch = {
      entry: buildSwitchEntry({
        from: { engine: 'claude', model: 'claude-opus-4-6' },
        to: { engine: 'codex', model: 'gpt-5.4', label: 'gpt-5.4' },
        sessionId: 's1',
      }),
      offset: 20,
      end: 30,
    }
    expect(wholeTurns([u1, call, engineSwitch])).toEqual([u1, call, engineSwitch])
  })
})
