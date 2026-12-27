import 'reflect-metadata'
import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { branchView } from '@kamin/bridge-client/transcript'
import { SegmentIndexBuilder } from '../pty/segment-index-builder'
import { claudeContinuation, recordUuid } from '../pty/claude-journal'
import { codexContinuation } from '../pty/codex-continuation'
import { CodexJournal } from '../pty/codex-journal'
import { readLogEntries } from './log-read'
import { unifiedLogPath } from './conversation-ref'
import { loadManifest, resetManifestCacheForTests } from './manifest'
import { slugDirOf, transcriptPathOf } from './native-paths'
import { startSegmentPump } from './running-segment'
import { UnifiedLog } from './unified-log'
import { planSwitch } from './switch-plan'
import { commitSwitch } from './switch-commit'
import { deliverOpened } from './switch-delivery'
import { deliverSwitchTail } from './switch-tail'
const rpc = vi.hoisted(() => ({
  request: vi.fn(async (method: string) => (method === 'thread/read' ? { thread: { path: null } } : {})),
}))
vi.mock('../codex/codex-runtime', () => ({
  codexRuntime: () => ({ host: async () => ({ owner: () => ({ rpc }), rpc }) }),
}))
const roots: string[] = []
afterEach(() => {
  rpc.request.mockClear()
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  for (const dir of roots.splice(0)) fs.rmSync(dir, { force: true, recursive: true })
})
async function roundTrip(rewind: boolean) {
  const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-'))
  const settingsDir = path.join(sessionsDir, 'c')
  const threadId = randomUUID()
  const file = transcriptPathOf(settingsDir, threadId)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.mkdirSync(settingsDir, { recursive: true })
  roots.push(sessionsDir, slugDirOf(settingsDir))
  const write = async (s: string) => {
    const journal = new CodexJournal(file, 'cwd', {
      refused: (e) => {
        throw e
      },
      lost: () => {},
      complete: (e) => e,
      observe: () => {},
    })
    const base = { at: Date.now(), threadId, turnId: 'turn-' + s }
    journal.add({ ...base, kind: 'turn.requestAccepted', clientUserMessageId: 'req-' + s, requestedEffort: null })
    journal.add({ ...base, kind: 'message.user', id: 'q-' + s, text: 'ask-' + s })
    journal.add({ ...base, kind: 'message.assistant', id: 'msg_' + s, text: 'reply-' + s })
    const usage = {
      totalTokens: 101,
      inputTokens: 100,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 1,
      reasoningOutputTokens: 0,
    }
    journal.add({ ...base, kind: 'usage', last: usage, total: usage, contextWindow: null })
    journal.add({ ...base, kind: 'turn.completed', status: 'completed' })
    await journal.settled(2000)
  }
  await write('A')
  const first = (await planSwitch({
    manifest: null,
    sessionsDir,
    from: { engine: 'codex', settingsDir, nativeId: threadId, model: null },
    target: { engine: 'claude', model: null },
    driver: { continuation: claudeContinuation },
  }))!
  expect(first.segment.nativeId).toBeTruthy()
  const native = first.segment.pump.file!
  const ref = first.ref
  roots.push(slugDirOf(first.segment.settingsDir), slugDirOf(ref.dir))
  commitSwitch(first)
  const parent = readLogEntries(native).at(-1)!.entry.uuid
  expect(parent).toBe(recordUuid('msg_A'))
  const ask = randomUUID(),
    reply = randomUUID()
  function claudeTurn(id: string, answer: string, marker: string) {
    fs.appendFileSync(
      native,
      [
        { type: 'user', uuid: id, parentUuid: parent, message: { role: 'user', content: 'ask-' + marker } },
        { type: 'assistant', uuid: answer, parentUuid: id, message: { role: 'assistant', content: 'reply-' + marker } },
        { type: 'system', subtype: 'turn_duration', uuid: randomUUID(), parentUuid: answer },
      ]
        .map((x) => JSON.stringify({ ...x, sessionId: first.segment.nativeId, timestamp: new Date().toISOString() }))
        .join('\n') + '\n',
    )
    startSegmentPump(ref)!.stop(true)
  }
  claudeTurn(ask, reply, 'B')
  if (rewind) claudeTurn(randomUUID(), randomUUID(), 'instead')
  const log = unifiedLogPath(ref)
  const back = (await planSwitch({
    manifest: loadManifest(ref.dir),
    sessionsDir,
    from: { engine: 'claude', settingsDir: first.segment.settingsDir, nativeId: first.segment.nativeId!, model: null },
    target: { engine: 'codex', model: null },
    driver: { continuation: codexContinuation },
  }))!
  expect(back.continuation.session).toBe('resume')
  expect(back.segment.nativeId).toBe(threadId)
  await deliverOpened(back, codexContinuation, threadId)
  commitSwitch(back)
  back.existing = true
  await deliverSwitchTail(back, codexContinuation, threadId, true, true)
  const sent = JSON.stringify(rpc.request.mock.calls.filter((c) => c[0] === 'thread/inject_items'))
  const live = new SegmentIndexBuilder()
  const add = (b: SegmentIndexBuilder, from = 0) => {
    for (const { entry, offset, end } of readLogEntries(log, from)) b.add(entry, offset, end)
  }
  add(live)
  const size = fs.statSync(log).size
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  await write('C')
  startSegmentPump(ref)!.stop(true)
  add(live, size)
  UnifiedLog.resetForTests()
  const rows = readLogEntries(log).map((i) => i.entry)
  expect(rows.some((r) => r.uuid === 'q-C')).toBe(true)
  const join = loadManifest(ref.dir)!.segments.at(-1)!.join
  expect(join?.native).toBe('msg_A')
  expect(rows.find((r) => r.uuid === 'q-C')?.parentUuid).toBe(join?.shared)
  expect(rows.find((r) => r.uuid === ask)).toBeTruthy()
  const cold = new SegmentIndexBuilder()
  add(cold)
  return { sent, rows, live: live.build().left ?? [], cold: cold.build().left ?? [], ask, reply }
}
it('ordinary Codex to Claude to Codex, no rewind: keep the middle exchange on both indexes', async () => {
  const { rows, live, cold, ask, reply, sent } = await roundTrip(false)
  expect(sent).toContain('ask-B')
  const view = branchView(rows)
  expect({ ask: view.abandoned.has(ask), reply: view.abandoned.has(reply), live, cold }).toEqual({
    ask: false,
    reply: false,
    live: [],
    cold: [],
  })
})
it('after a real Claude branch, the third prompt should not throw out the replacement', async () => {
  const { rows, ask } = await roundTrip(true)
  const view = branchView(rows)
  const instead = rows.find((r) => r.message?.content === 'ask-instead')!
  expect(view.abandoned.has(ask)).toBe(true)
  expect(view.abandoned.has(instead.uuid)).toBe(false)
})
it('after a Claude rewind the native Codex delivery should not carry the discarded exchange', async () => {
  const { sent } = await roundTrip(true)
  expect(sent).toContain('ask-instead')
  expect(sent).not.toContain('ask-B')
  expect(sent).not.toContain('reply-B')
})
