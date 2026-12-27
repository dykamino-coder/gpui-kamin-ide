import { afterEach, expect, it } from 'vitest'
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { DuckDBInstance } from '@duckdb/node-api'
import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { initSchema } from '../stats/database/schema'
import { pagedIndexStore, type PagedIndexStore } from '../stats/database/paged-index-store'
import { accumulateJsonlStats, checkpointJsonlStats, resetJsonlStats } from './session-jsonl-stats'
import { JsonlWatcher } from './jsonl-watcher'
import { HISTORY_PAGE_RECORDS, readHistoryPage } from './jsonl-page'
import { partsOf } from './jsonl-watcher.test-support'
import { ConversationCostPublisher } from './conversation-cost-publisher'
import { CHECKPOINT_BYTES, PagedIndexCache } from './paged-index-cache'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const line = (entry: object) => JSON.stringify(entry) + '\n'
const prompt = line({ type: 'user', uuid: 'prompt', message: { content: 'PRIVATE_PROMPT' } })
const agent = line({
  type: 'assistant',
  uuid: 'ask',
  message: {
    id: 'response',
    content: [
      { type: 'tool_use', id: 'launch', name: 'Agent', input: { name: 'explorer', prompt: 'PRIVATE_TOOL_INPUT' } },
    ],
    usage: { input_tokens: 15, output_tokens: 3 },
  },
})
const response = (n: number) =>
  line({
    type: 'assistant',
    uuid: 'answer' + n,
    message: {
      id: 'response',
      content: 'PRIVATE_REPLY',
      usage: { input_tokens: 15, output_tokens: n },
    },
  })
const usage = line({
  type: 'system',
  uuid: 'use',
  engine: 'codex',
  subtype: 'api_usage',
  usage: { input_tokens: 20 },
})
const boundary = line({ type: 'system', uuid: 'compact', subtype: 'compact_boundary', timestamp: '2026-01-01' })
const receipt = line({
  type: 'user',
  uuid: 'receipt',
  message: { content: [{ type: 'tool_result', tool_use_id: 'launch', content: 'PRIVATE_RESULT' }] },
  toolUseResult: { status: 'completed', agentId: 'explorer' },
})
const pad = () => line({ type: 'progress', uuid: 'fill', data: 'x'.repeat(CHECKPOINT_BYTES) })
async function journal(text: string) {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-index-'))
  dirs.push(dir)
  const file = join(dir, 'journal.jsonl')
  await writeFile(file, text)
  return file
}

function memoryStore() {
  let data: Buffer | undefined
  return {
    valid: () => true,
    read: async () => data,
    write: async (bytes: Buffer) => {
      data = bytes
    },
  }
}

async function scan(file: string, store?: PagedIndexStore, version = 'v1', waitForWrite = false) {
  const session = {} as PtySession
  const publisher = new ConversationCostPublisher(
    () => {},
    undefined,
    () => 'unpriced',
  )
  let index: unknown
  let title: string | undefined
  let refusedName: string | undefined
  const folded: string[] = []
  const applyTitle = (entry: JsonlEntry, refused = false) => {
    if (refused) refusedName = (entry as { aiTitle?: string }).aiTitle
    else title = String(entry.message?.content)
  }
  const w = new JsonlWatcher(
    Date.now(),
    () => true,
    (status) => {
      if (status.segmentIndex) index = status.segmentIndex
    },
    undefined,
    undefined,
    undefined,
    undefined,
    () => {
      resetJsonlStats(session)
      publisher.reset(file)
    },
    (entry, end, path, start, toolCalls) => {
      folded.push(entry.uuid)
      accumulateJsonlStats(session, entry)
      publisher.accept(entry, end, path, toolCalls)
      if (entry.uuid === 'prompt') {
        applyTitle(entry)
        w.noteTitle('prompt', start, end)
      }
      if (entry.uuid === 'refused') {
        applyTitle(entry, true)
        w.noteTitle('refused', start, end)
      }
    },
    undefined,
    { mode: 'paged' },
  )
  Object.assign(partsOf(w).at, { filePath: file })
  let saved = false
  if (store)
    w.openIndexCache = () =>
      new PagedIndexCache(
        session,
        publisher,
        {
          ...store,
          write: async (bytes) => {
            await store.write(bytes)
            saved = true
          },
        },
        version,
        applyTitle,
      )
  w.onStatsReady = (path) => publisher.finishReplay(path)
  try {
    w.replayAll({ mode: 'paged' })
    await expect.poll(() => !!index, { timeout: 10_000, interval: 10 }).toBe(true)
    if (waitForWrite) await expect.poll(() => saved, { timeout: 5_000, interval: 10 }).toBe(true)
    return {
      folded,
      refusedName,
      result: { index, title, publisher: publisher.checkpoint(), live: checkpointJsonlStats(session) },
    }
  } finally {
    w.stop()
    publisher.dispose()
  }
}

it('restores Tools from a recorded Antigravity journal with both calls outside the page', async () => {
  // Sanitized stand recording shared with engine-chat-records.test.ts.
  const fixture = join(__dirname, '../../../../packages/client/test/view/fixtures/engine-chat-records.json')
  const { antigravity }: { antigravity: JsonlEntry[] } = JSON.parse(await readFile(fixture, 'utf8'))
  const tail = Array.from({ length: HISTORY_PAGE_RECORDS }, (_, i) =>
    line({ type: 'user', uuid: `tail-${i}`, message: { role: 'user', content: 'next' } }),
  ).join('')
  const text = pad() + antigravity.map(line).join('') + tail
  const file = await journal(text)
  const page = await readHistoryPage(file, Buffer.byteLength(text))
  expect(page.records).toHaveLength(HISTORY_PAGE_RECORDS)
  expect(page.records.every((row) => row.uuid.startsWith('tail-'))).toBe(true)

  const store = memoryStore()
  const first = await scan(file, store, 'v1', true)
  const restored = await scan(file, store)
  expect(restored.folded).toEqual([])
  for (const { result } of [first, restored]) {
    expect(result.index).toHaveProperty('toolUsage', [
      { name: 'Agent', count: 1, failed: 0, lastTs: '2026-12-14T11:01:36Z' },
      { name: 'read_file', count: 1, failed: 1, lastTs: '2026-12-14T11:02:01Z' },
    ])
    expect(result.publisher.statistics.totals.toolCalls).toBe(2)
  }
})

it('restores complete counts, compact boundaries and agent state, then folds only appended rows', async () => {
  const file = await journal(pad() + prompt + boundary + usage + agent + response(5))
  const store = memoryStore()
  const first = await scan(file, store, 'v1', true)
  const encoded = await store.read()
  expect(encoded).toBeDefined()
  expect(inflateSync(encoded!).toString()).not.toContain('PRIVATE_')
  const cached = await scan(file, store)
  expect(cached.folded).toEqual([])
  expect(cached.result.index).toMatchObject({ toolUsage: [{ name: 'Agent', count: 1, failed: 0 }] })
  expect(cached.result).toEqual(first.result)
  await appendFile(file, response(7) + usage + receipt + agent)
  const tail = await scan(file, store)
  expect(tail.folded).toEqual(['answer7', 'use', 'receipt', 'ask'])
  expect(tail.result).toEqual((await scan(file)).result)
  expect(tail.result.publisher.statistics.totals).toMatchObject({
    assistantMessages: 1,
    userMessages: 1,
    toolCalls: 1,
    compactions: 1,
    tokens: 42,
  })
})

it.each(['paged', 'full'])('publishes new tool results and calls once on the %s live tail', async (mode) => {
  const file = await journal(agent + boundary)
  const indexes: unknown[] = []
  const watcher = new JsonlWatcher(
    Date.now(),
    () => true,
    (status) => {
      if (status.segmentIndex) indexes.push(status.segmentIndex)
    },
  )
  const parts = partsOf(watcher)
  parts.at.filePath = file
  try {
    watcher.replayAll(mode === 'paged' ? { mode } : undefined)
    await expect.poll(() => indexes.at(-1)).toMatchObject({ toolUsage: [{ count: 1, failed: 0 }] })
    const failure = receipt.replace('"tool_result"', '"tool_result","is_error":true')
    await appendFile(file, failure + agent.replaceAll('launch', 'next').replace('ask', 'again'))
    await parts.tail.check()
    const expected = { toolUsage: [{ name: 'Agent', count: 2, failed: 1 }] }
    await expect.poll(() => indexes.at(-1)).toMatchObject(expected)
    indexes.length = 0
    watcher.replayAll()
    await expect.poll(() => indexes.at(-1)).toMatchObject(expected)
  } finally {
    watcher.stop()
  }
})

it("restores the engine's name that is not the chat's beside the title", async () => {
  const name = line({ type: 'ai-title', uuid: 'refused', aiTitle: 'Teammate says done' })
  const file = await journal(pad() + prompt + name)
  const store = memoryStore()
  expect((await scan(file, store, 'v1', true)).refusedName).toBe('Teammate says done')
  const cached = await scan(file, store)
  expect(cached).toMatchObject({ folded: [], refusedName: 'Teammate says done', result: { title: 'PRIVATE_PROMPT' } })
})

it('preserves agent order across sparse read batches and oversized rows', async () => {
  const pairs = Array.from({ length: 12 }, (_, i) =>
    (agent + receipt)
      .replaceAll('launch', 'launch-' + i)
      .replaceAll('explorer', 'explorer-' + i)
      .replace('PRIVATE_RESULT', i === 5 ? 'x'.repeat(550_000) : 'result'),
  )
  const file = await journal(pad() + prompt + pairs.join('') + boundary)
  const store = memoryStore()
  const first = await scan(file, store, 'v1', true)
  const refs = JSON.parse(inflateSync((await store.read())!).toString()).agents
  expect(refs.length).toBeGreaterThan(8)
  const cached = await scan(file, store)
  expect(cached.folded).toEqual([])
  expect(cached.result).toEqual(first.result)
})

it('rejects partial rewrites even with the same first and last rows, truncation, broken data and old formats', async () => {
  const start = pad() + prompt
  const file = await journal(start + response(4) + boundary)
  const store = memoryStore()
  await scan(file, store, 'v1', true)
  expect((await scan(file, store, 'v2', true)).folded).toContain('answer4')
  await writeFile(file, start + response(9) + boundary + receipt)
  const rewritten = await scan(file, store, 'v2')
  expect(rewritten.folded).toContain('answer9')
  expect(rewritten.result.publisher.statistics.totals.tokens).toBe(24)
  const valid = await store.read()
  await store.write(Buffer.from('broken'))
  expect((await scan(file, store, 'v1', true)).result).toEqual(rewritten.result)
  expect((await scan(file, store)).folded).toEqual([])
  await store.write(valid!)
  await writeFile(file, prompt)
  expect((await scan(file, store)).folded).toEqual(['prompt'])
})

it('scopes DuckDB bytes to the live owner and skips deleted sessions', async () => {
  const instance = await DuckDBInstance.create(':memory:')
  const db = await instance.connect()
  try {
    await initSchema(db)
    await db.run("INSERT INTO session_tokens(session_id,token_id,created_at) VALUES ('chat','owner','2026-01-01')")
    const owner = { cliConversationId: 'chat', tokenId: 'owner' }
    const store = pagedIndexStore(owner, async () => db)
    const other = pagedIndexStore({ ...owner, tokenId: 'other' }, async () => db)
    await store.write(Buffer.from([1, 2]))
    await other.write(Buffer.from([3]))
    expect(await other.read()).toBeUndefined()
    expect(Array.from((await store.read())!)).toEqual([1, 2])
    owner.cliConversationId = 'next'
    expect(await store.read()).toBeUndefined()
    owner.cliConversationId = 'chat'
    await db.run("UPDATE session_tokens SET deleted=1 WHERE session_id='chat'")
    expect(await store.read()).toBeUndefined()
  } finally {
    db.closeSync()
    instance.closeSync()
  }
})
