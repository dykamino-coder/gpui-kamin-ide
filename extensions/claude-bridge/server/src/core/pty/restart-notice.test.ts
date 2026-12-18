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
import { readLogEntriesWithSwitches } from '../conversation/unified-log'
import { TURN_INTERRUPTED, interruptedTurn } from './restart-notice'
import { transcriptFrames } from './session-jsonl-wiring'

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

function session(work: 'turn' | 'submission' | null, engine: PtySession['engine'] = 'claude') {
  const frames: Record<string, unknown>[] = []
  const live = {
    id: 's1',
    engine,
    ws: { readyState: 1, bufferedAmount: 0, send: (text: string) => frames.push(JSON.parse(text)) },
    agentInput: { liveWork: () => work },
    jsonlWatcher: { getFilePath: () => file },
  } as unknown as PtySession
  return { live, frames }
}

const replayed = (entries: JsonlEntry[], engine: PtySession['engine'] = 'claude') =>
  transcriptFrames(engine, false, 's1').entries(entries, true, file).entries as JsonlEntry[]

it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s: records a turn the restart cut, sends it and replays it once after the last row',
  (engine) => {
    const { live, frames } = session('turn', engine)
    const record = interruptedTurn(live)
    expect(record).toBeTypeOf('function')
    record?.()
    const sent = frames.find((frame) => frame.type === 'jsonl:entries') as { entries: JsonlEntry[] } | undefined
    expect(sent?.entries).toEqual([
      expect.objectContaining({ type: 'system', subtype: TURN_INTERRUPTED, level: 'error', parentUuid: 'a1' }),
    ])
    const rows = readLogEntriesWithSwitches(file).map((item) => item.entry)
    expect(rows.map((row) => row.uuid)).toEqual(['u1', 'a1'])
    const shown = replayed(rows, engine)
    expect(shown.map((row) => (row as { subtype?: string }).subtype ?? row.uuid)).toEqual([
      'u1',
      'a1',
      TURN_INTERRUPTED,
    ])
    expect(
      replayed(rows, engine).filter((row) => (row as { subtype?: string }).subtype === TURN_INTERRUPTED),
    ).toHaveLength(1)
  },
)

it('records nothing for an idle chat or one only sending a message', () => {
  for (const work of [null, 'submission'] as const) {
    const { live, frames } = session(work)
    expect(interruptedTurn(live)).toBeUndefined()
    expect(frames).toEqual([])
  }
  expect(replayed(readLogEntriesWithSwitches(file).map((item) => item.entry))).toHaveLength(2)
})
