import { testDirectorySync } from '../../../test-support/test-directory.mts'
import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { previewHistory } from './session-history-preview'
import { JsonlWatcher } from './jsonl-watcher'

// The opening sends a resumed chat's history through the watcher's own page
// reader; the session's watcher later goes on from where it ended, so the
// client gets every record once and no second "searching".

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })))

const record = (uuid: string, type: 'user' | 'assistant') =>
  JSON.stringify({
    uuid,
    type,
    timestamp: new Date(0).toISOString(),
    message: { role: type, content: [{ type: 'text', text: `${type} ${uuid}` }] },
  }) + '\n'

function transcript(): string {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'history-preview-'))
  dirs.push(dir)
  const file = path.join(dir, 'conv-1.jsonl')
  fs.writeFileSync(file, record('a', 'user') + record('b', 'assistant') + record('c', 'user'))
  return file
}

function client() {
  const frames: any[] = []
  const ws = { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)) }
  return { ws: ws as any, frames }
}

const uuids = (frames: any[]) =>
  frames.filter((f) => f.type === 'jsonl:entries').flatMap((f) => f.entries.map((e: any) => e.uuid))

it('sends the paged history at once and hands the session watcher where it ended', async () => {
  const file = transcript()
  const { ws, frames } = client()
  const preview = previewHistory({
    ws,
    sessionId: 's-new',
    engine: 'antigravity',
    conversation: false,
    transcript: file,
    history: { mode: 'paged' },
  })
  await preview.done
  expect(uuids(frames)).toEqual(['a', 'b', 'c'])
  expect(frames.filter((f) => f.type === 'jsonl:entries').every((f) => f.replay === true)).toBe(true)
  expect(frames.at(-1)).toMatchObject({ type: 'jsonl:status', replayComplete: true })
  const continued = preview.continuation()
  expect(continued).toMatchObject({ mode: 'paged', continued: true, cursor: { pos: fs.statSync(file).size } })

  // The CLI starts later and writes on; its watcher sends only what is new.
  fs.appendFileSync(file, record('d', 'assistant'))
  const later: any[] = []
  let complete!: () => void
  const replayed = new Promise<void>((resolve) => (complete = resolve))
  const watcher = new JsonlWatcher(
    0,
    (entries) => {
      later.push({ type: 'jsonl:entries', entries })
      return true
    },
    (status) => {
      later.push({ type: 'jsonl:status', ...status })
      if (status.replayComplete) complete()
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => true,
    continued,
  )
  watcher.start(file)
  await replayed
  watcher.stop()
  expect(uuids(later)).toEqual(['d'])
  expect(later.some((f) => f.type === 'jsonl:status' && f.status === 'searching')).toBe(false)
})

it('a chat whose transcript is not there yet says so and leaves the client history alone', async () => {
  const { ws, frames } = client()
  const missing = path.join(os.tmpdir(), 'history-preview-missing', 'none.jsonl')
  const preview = previewHistory({
    ws,
    sessionId: 's-new',
    engine: 'claude',
    conversation: false,
    transcript: missing,
    history: { mode: 'paged' },
  })
  await preview.done
  expect(uuids(frames)).toEqual([])
  expect(frames.at(-1)).toMatchObject({ type: 'jsonl:status', replayComplete: true })
  expect(preview.continuation()).toBeUndefined()
})
