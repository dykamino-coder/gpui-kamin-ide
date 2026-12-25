// The Todos and Plan lists of a transcript no page holds whole. The index the
// watcher announces carries them, from a full read and from a saved checkpoint.
import { afterEach, expect, it } from 'vitest'
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import type { TaskHistory } from '@kamin/bridge-contracts/task-history-index'
import type { PtySession } from '../types/pty'
import { ConversationCostPublisher } from './conversation-cost-publisher'
import { JsonlWatcher } from './jsonl-watcher'
import { partsOf } from './jsonl-watcher.test-support'
import { CHECKPOINT_BYTES, PagedIndexCache } from './paged-index-cache'
import { accumulateJsonlStats, resetJsonlStats } from './session-jsonl-stats'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

let uuid = 0
const line = (type: string, content: unknown) =>
  JSON.stringify({ type, uuid: 'u' + uuid++, message: { content } }) + '\n'
const call = (id: string, name: string, input: unknown) => line('assistant', [{ type: 'tool_use', id, name, input }])
const answer = (id: string, content = 'ok', is_error = false) =>
  line('user', [{ type: 'tool_result', tool_use_id: id, content, is_error }])
const todos = (id: string, text: string) => call(id, 'TodoWrite', { todos: [{ content: text, status: 'pending' }] })
const pad = () => JSON.stringify({ type: 'progress', uuid: 'fill', data: 'x'.repeat(CHECKPOINT_BYTES) }) + '\n'

async function journal(text: string) {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-lists-'))
  dirs.push(dir)
  const file = join(dir, 'journal.jsonl')
  await writeFile(file, text)
  return file
}

function store() {
  let data: Buffer | undefined
  return {
    valid: () => true,
    read: async () => data,
    write: async (bytes: Buffer) => {
      data = bytes
    },
  }
}

async function open(file: string, saved?: ReturnType<typeof store>) {
  const session = {} as PtySession
  const publisher = new ConversationCostPublisher(
    () => {},
    undefined,
    () => 'unpriced',
  )
  const folded: string[] = []
  let lists: TaskHistory | undefined
  const w = new JsonlWatcher(
    Date.now(),
    () => true,
    (status) => {
      lists = (status.segmentIndex as { lists?: TaskHistory } | undefined)?.lists ?? lists
    },
    undefined,
    undefined,
    undefined,
    undefined,
    () => {
      resetJsonlStats(session)
      publisher.reset(file)
    },
    (entry, end, path) => {
      folded.push(entry.uuid)
      accumulateJsonlStats(session, entry)
      publisher.accept(entry, end, path)
    },
    undefined,
    { mode: 'paged' },
  )
  Object.assign(partsOf(w).at, { filePath: file })
  if (saved) w.openIndexCache = () => new PagedIndexCache(session, publisher, saved, 'v1', () => {})
  w.onStatsReady = (path) => publisher.finishReplay(path)
  try {
    w.replayAll({ mode: 'paged' })
    await expect.poll(() => !!lists, { timeout: 10_000, interval: 10 }).toBe(true)
    if (saved) await expect.poll(async () => !!(await saved.read()), { timeout: 5_000, interval: 10 }).toBe(true)
    return { folded, lists: lists! }
  } finally {
    w.stop()
    publisher.dispose()
  }
}

it('announces the lists written before the rows a page gets, and reads them back from a checkpoint', async () => {
  const file = await journal(
    todos('old', 'PRIVATE_OLD') +
      answer('old') +
      todos('list', 'PRIVATE_LIST') +
      answer('list') +
      call('c1', 'TaskCreate', { subject: 'PRIVATE_TASK' }) +
      answer('c1', 'Task #7 created successfully: PRIVATE_TASK') +
      call('u1', 'TaskUpdate', { taskId: '7', status: 'in_progress' }) +
      answer('u1') +
      todos('refused', 'PRIVATE_REFUSED') +
      answer('refused', 'denied', true) +
      pad(),
  )
  const saved = store()
  const first = await open(file, saved)
  const text = JSON.stringify(first.lists.rows)
  expect(text).toContain('PRIVATE_LIST')
  expect(text).toContain('Task #7 created successfully')
  expect(text).toContain('in_progress')
  expect(text).not.toMatch(/PRIVATE_(OLD|REFUSED)/)
  expect(inflateSync((await saved.read())!).toString()).not.toContain('PRIVATE_')
  const again = await open(file, saved)
  expect(again.folded).toEqual([])
  expect(again.lists).toEqual(first.lists)
  await appendFile(file, call('u2', 'TaskUpdate', { taskId: '7', status: 'completed' }) + answer('u2'))
  const tail = await open(file, saved)
  expect(tail.folded).toHaveLength(2)
  expect(tail.lists).toEqual((await open(file)).lists)
  expect(JSON.stringify(tail.lists.rows)).toContain('completed')
})

it('says when a transcript has no lists, so the ones of the transcript it replaced go', async () => {
  const { lists } = await open(await journal(line('user', 'hello')))
  expect(lists.rows).toEqual([])
})
