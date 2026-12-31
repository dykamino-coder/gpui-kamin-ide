// A turn cut by a server restart ends with a service row in the chat: the
// server records the fact next to the transcript when it shuts down during a
// turn, sends it to a connected client, and every later replay of the chat
// shows it after the last row the turn wrote. Models never read it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { applyDeterministicStatus } from '../hooks/bridge-status-hooks'
import { readLogEntriesWithSwitches } from '../conversation/switched-log'
import type { HistoryEnd } from './transcript-touch'
import { TURN_INTERRUPTED, interruptedTurn } from './restart-notice'
import { transcriptFrames } from './session-jsonl-wiring'
import { JsonlWatcher } from './jsonl-watcher'
import { freezeTurnState } from './session-publication'
import { forgetQueueReceipt, publishSubmission, recordSubmissionRow, registerSubmission } from './submission-receipts'

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-notice-'))
  file = path.join(dir, 'chat.jsonl')
  fs.writeFileSync(
    file,
    [
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'run the build' } },
      { type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { role: 'assistant', content: [] } },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n') + '\n',
  )
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function session(work: 'turn' | 'submission' | null, id = 's1') {
  const frames: Record<string, unknown>[] = []
  const live = {
    id,
    engine: 'claude',
    ws: { readyState: 1, bufferedAmount: 0, send: (text: string) => frames.push(JSON.parse(text)) },
    agentInput: { liveWork: () => work },
    jsonlWatcher: { getFilePath: () => file },
  } as unknown as PtySession
  return { live, frames }
}

const replayed = (entries: JsonlEntry[]) =>
  transcriptFrames('claude', false, 's1').entries(entries, true, file).entries as JsonlEntry[]

it('records a turn the restart cut, sends it to the client and shows it on every replay after the last row', async () => {
  const { live, frames } = session('turn')
  const record = interruptedTurn(live)
  expect(record).toBeTypeOf('function')
  record?.()
  const sent = frames.find((frame) => frame.type === 'jsonl:entries') as { entries: JsonlEntry[] } | undefined
  expect(sent?.entries).toEqual([
    expect.objectContaining({ type: 'system', subtype: TURN_INTERRUPTED, level: 'error', parentUuid: 'a1' }),
  ])
  const rows = (await readLogEntriesWithSwitches(file)).map((item) => item.entry)
  expect(rows.map((row) => row.uuid)).toEqual(['u1', 'a1'])
  const shown = replayed(rows)
  expect(shown.map((row) => (row as { subtype?: string }).subtype ?? row.uuid)).toEqual(['u1', 'a1', TURN_INTERRUPTED])
  expect(replayed(rows).filter((row) => (row as { subtype?: string }).subtype === TURN_INTERRUPTED)).toHaveLength(1)
})

it('records nothing for an idle chat or one only sending a message', async () => {
  for (const work of [null, 'submission'] as const) {
    const { live, frames } = session(work)
    expect(interruptedTurn(live)).toBeUndefined()
    expect(frames).toEqual([])
  }
  expect(replayed((await readLogEntriesWithSwitches(file)).map((item) => item.entry))).toHaveLength(2)
})

it('keeps the client on the turn it saw when the stopped CLI reports idle before the socket closes', () => {
  const { live, frames } = session('turn', 's2')
  applyDeterministicStatus(live, 'UserPromptSubmit', {} as never)
  const record = interruptedTurn(live)
  freezeTurnState(live.id) // as shutdownAll does
  applyDeterministicStatus(live, 'SessionEnd', {} as never)
  record?.()
  expect(frames.filter((frame) => frame.type === 'session:activity').map((frame) => frame.isWorking)).toEqual([true])
  expect(frames.at(-1)).toMatchObject({ type: 'jsonl:entries' })
})

/** What a client is sent that holds the file up to cursor. */
async function shownTo(history: ConstructorParameters<typeof JsonlWatcher>[10]) {
  const rows: JsonlEntry[] = []
  const frames = transcriptFrames('claude', false, 's1')
  let done = () => {}
  const complete = new Promise<void>((resolve) => (done = resolve))
  const watcher: JsonlWatcher = new JsonlWatcher(
    0,
    (entries, replay) => rows.push(...(frames.entries(entries, replay, file).entries as JsonlEntry[])) > 0,
    (status) => status.replayComplete && done(),
    ...([undefined, undefined, undefined, undefined, undefined, undefined, undefined] as const),
    history,
  )
  watcher.start(file)
  await complete
  const end = watcher.historyEnd() as HistoryEnd
  watcher.stop()
  return { end, rows: rows.map((row) => (row as { subtype?: string }).subtype ?? row.uuid) }
}

it('tells a client that comes back with every row of the cut turn, once', async () => {
  const { end } = await shownTo({ mode: 'paged' })
  interruptedTurn(session('turn').live)?.()
  const back = await shownTo({ mode: 'paged', cursor: end })
  expect(back.rows).toEqual([TURN_INTERRUPTED])
  // The session's own watcher goes on from what the opening has shown.
  expect((await shownTo({ mode: 'paged', cursor: back.end, continued: true })).rows).toEqual([])
  // Its copy of the chat has no service rows: after the next turn it still learns of this one.
  const next = { type: 'user', uuid: 'u2', parentUuid: 'a1', message: { role: 'user', content: 'go on' } }
  fs.appendFileSync(file, JSON.stringify(next) + '\n')
  expect((await shownTo({ mode: 'paged', cursor: end })).rows).toEqual([TURN_INTERRUPTED, 'u2'])
  const { end: all } = await shownTo({ mode: 'paged' })
  expect((await shownTo({ mode: 'paged', cursor: all })).rows).toEqual([TURN_INTERRUPTED])
})

const retryOf = (frames: Record<string, unknown>[]) =>
  (frames.findLast((frame) => frame.type === 'jsonl:entries') as { entries: { retry?: unknown }[] }).entries[0]!.retry

it.each(['claude', 'codex', 'antigravity'] as const)(
  'names the message of a cut %s turn, never the ones that waited behind it',
  (engine) => {
    const { live, frames } = session('turn', `retry-${engine}`)
    live.engine = engine
    const original = { text: 'run the build', attachments: [{ path: '/tmp/a.png', name: 'a.png', ext: 'png' }] }
    const receipt = (id: string, text: string, state: 'queued' | 'read', more = {}) => {
      registerSubmission(live, id, text, id === 'm1' ? { original } : undefined)
      if (state === 'read') recordSubmissionRow(live, id, `row-${id}`)
      publishSubmission(live, {
        type: 'session:submission',
        sessionId: live.id,
        id,
        text,
        state,
        createdAt: 1,
        ...more,
      } as never)
    }
    receipt('orphan', 'missing parent', 'read', { cutIn: true })
    interruptedTurn(live)?.()
    expect.soft(retryOf(frames)).toBeUndefined()
    receipt('m0', 'earlier', 'read')
    receipt('m1', 'run the build\n/tmp/a.png', 'read')
    receipt('m2', 'and then test', 'queued')
    interruptedTurn(live)?.()
    expect(retryOf(frames)).toMatchObject({
      uuids: ['row-m1'],
      text: 'run the build\n/tmp/a.png',
      draft: { text: 'run the build' },
    })
    receipt('m3', 'with coverage', 'read', { cutIn: true })
    interruptedTurn(live)?.()
    expect(retryOf(frames)).toEqual({
      uuids: ['row-m1', 'row-m3'],
      text: 'run the build\n/tmp/a.png\n\nwith coverage',
      draft: { text: 'run the build\n\nwith coverage', attachments: original.attachments },
    })
    receipt('m2', 'and then test', 'read')
    interruptedTurn(live)?.()
    expect.soft(retryOf(frames)).toEqual({ uuids: ['row-m2'], text: 'and then test' })
    receipt('m3', 'with coverage', 'read', { cutIn: true })
    interruptedTurn(live)?.()
    expect.soft(retryOf(frames)).toEqual({ uuids: ['row-m2'], text: 'and then test' })
    publishSubmission(live, { id: 'unsettled', state: 'sending', text: 'maybe next' })
    interruptedTurn(live)?.()
    expect.soft(retryOf(frames)).toBeUndefined()
    publishSubmission(live, { id: 'unsettled', state: 'uncertain' })
    forgetQueueReceipt(live, 'unsettled')
    interruptedTurn(live)?.()
    expect.soft(retryOf(frames)).toBeUndefined()
    receipt('confirmed', 'confirmed', 'read')
    publishSubmission(live, { id: 'terminal', state: 'fallback', committed: true, text: 'newer terminal turn' })
    interruptedTurn(live)?.()
    expect.soft(retryOf(frames)).toBeUndefined()
    receipt('history', 'unseen old receipt', 'read', { snapshot: true })
    interruptedTurn(live)?.()
    expect.soft(retryOf(frames)).toBeUndefined()
    receipt('base', 'continue', 'read')
    receipt('m4', 'one more thing', 'read', { cutIn: true })
    forgetQueueReceipt(live, 'base')
    interruptedTurn(live)?.()
    expect.soft(retryOf(frames)).toBeUndefined()
  },
)
