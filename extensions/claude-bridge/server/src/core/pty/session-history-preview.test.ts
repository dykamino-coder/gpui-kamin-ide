import { afterEach, expect, it, vi } from 'vitest'
import * as agents from './agents-cost'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { continueFrom, previewHistory } from './session-history-preview'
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-preview-'))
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

function collector() {
  const frames: any[] = []
  let complete!: () => void
  const completed = new Promise<void>((resolve) => (complete = resolve))
  const args = [
    (entries: unknown[]) => (frames.push({ type: 'jsonl:entries', entries }), true),
    (status: any) => {
      frames.push({ type: 'jsonl:status', ...status })
      if (status.replayComplete) complete()
    },
  ] as const
  return { frames, completed, args }
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
}

const uuids = (frames: any[]) =>
  frames.filter((f) => f.type === 'jsonl:entries').flatMap((f) => f.entries.map((e: any) => e.uuid))

it('publishes the full sleeping chat cost even when its only priced answer precedes the page', async () => {
  const file = transcript()
  const answer = JSON.parse(record('priced', 'assistant'))
  Object.assign(answer.message, {
    id: 'answer',
    model: 'claude-haiku-4-5',
    usage: { input_tokens: 1000, output_tokens: 100 },
  })
  fs.appendFileSync(
    file,
    JSON.stringify(answer) + '\n' + Array.from({ length: 210 }, (_, i) => record('u' + i, 'user')).join(''),
  )
  const before = fs.readFileSync(file)
  const { ws, frames } = client()
  const preview = previewHistory({
    ws,
    sessionId: 'asleep',
    engine: 'claude',
    conversation: false,
    transcript: file,
    history: { mode: 'paged' },
    index: () => true,
  })
  try {
    await preview.done
    await until(() => frames.some((f) => f.segmentIndex))
    expect(uuids(frames)).not.toContain('priced')
    expect(frames.some((f) => f.segmentIndex)).toBe(true)
    expect(frames.find((f) => f.type === 'session:cost')?.cost.cost).toBeCloseTo(0.0015, 6)
    expect(fs.readFileSync(file)).toEqual(before)
  } finally {
    preview.stop()
  }
})

it('includes an early agent rollup in the first sleeping total', async () => {
  const { ws, frames } = client()
  const read = vi
    .spyOn(agents, 'previewAgentsCost')
    .mockResolvedValue([{ engine: 'claude', usd: 0.26, unpricedTokens: 0 }])
  const preview = previewHistory({
    ws,
    sessionId: 'sleep',
    engine: 'claude',
    conversation: false,
    transcript: transcript(),
    history: { mode: 'paged' },
    index: () => true,
    stillAsleep: () => true,
  })
  try {
    await preview.done
    await until(() => frames.some((f) => f.type === 'session:cost'))
    expect(frames.find((f) => f.type === 'session:cost')?.cost.cost).toBe(0.26)
  } finally {
    preview.stop()
    read.mockRestore()
  }
})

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

// A hibernated chat is woken by a new session. Its watcher goes on from the
// end the stopped one had delivered, the tail included: no second replay of
// the whole transcript, no progress frames, one completion (NOT-LOADED).
it('a woken chat continues after everything the stopped watcher delivered, its tail included', async () => {
  const file = transcript()
  const before = collector()
  const stopped = new JsonlWatcher(
    0,
    ...before.args,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => true,
    { mode: 'paged' },
  )
  stopped.start(file)
  await before.completed
  fs.appendFileSync(file, record('d', 'assistant'))
  await until(() => uuids(before.frames).includes('d'))
  const end = stopped.historyEnd()
  stopped.stop()
  expect(end?.pos).toBe(fs.statSync(file).size)

  fs.appendFileSync(file, record('e', 'user')) // written while the new CLI starts
  const after = collector()
  const woken = new JsonlWatcher(
    0,
    ...after.args,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => true,
    continueFrom(end),
  )
  woken.start(file)
  await after.completed
  woken.stop()
  expect(uuids(after.frames)).toEqual(['e'])
  expect(
    after.frames.filter((f) => f.type === 'jsonl:status' && (f.replayProgress || f.status === 'searching')),
  ).toEqual([])
  expect(after.frames.filter((f) => f.type === 'jsonl:status' && f.replayComplete)).toHaveLength(1)
})

// Claude sets the time of the transcript it resumes: the woken chat, shown up to
// its end already, was sent whole again for it (the screen blinked).
it('a woken chat is not sent again when the CLI only sets the time of its transcript', async () => {
  const file = transcript()
  const before = collector()
  const watch = (frames: ReturnType<typeof collector>, history: ReturnType<typeof continueFrom>) => {
    const none = undefined
    const w = new JsonlWatcher(0, ...frames.args, none, none, none, none, none, none, () => true, history)
    w.start(file)
    return w
  }
  const stopped = watch(before, { mode: 'paged' })
  await before.completed
  const end = stopped.historyEnd()
  stopped.stop()
  const after = collector()
  const woken = watch(after, continueFrom(end))
  await after.completed
  fs.utimesSync(file, new Date(1_800_000_000_000), new Date(1_800_000_000_000))
  fs.appendFileSync(file, '')
  await new Promise((done) => setTimeout(done, 2500))
  fs.appendFileSync(file, record('e', 'user'))
  await until(() => uuids(after.frames).includes('e'))
  woken.stop()
  expect(uuids(after.frames)).toEqual(['e'])
  expect(after.frames.some((f) => f.type === 'jsonl:status' && f.compacted)).toBe(false)
})
