import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EXECUTOR_LIMITS, McpExecutorJournal } from './mcp-executor-journal'

const budget = EXECUTOR_LIMITS.bytes
let dir: string
let journal: McpExecutorJournal
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-receipts-'))
  journal = new McpExecutorJournal(dir)
  await journal.id()
})
afterEach(async () => {
  vi.restoreAllMocks()
  EXECUTOR_LIMITS.bytes = budget
  await fs.rm(dir, { recursive: true, force: true })
})

async function save() {
  await journal.claim('one', 'a')
  const result = { text: 'Привет 😀' }
  await journal.complete('one', { type: 'mcp:response', requestId: 'a', result })
  return result
}
async function receipt() {
  return path.join(dir, (await fs.readdir(dir)).find(name => name !== 'identity.json')!)
}

it('replays the persisted result even if the caller or another transport mutates its copy', async () => {
  const original = await save()
  original.text = 'modified'
  const first = await journal.claim('one', 'a')
  expect(first).toMatchObject({ outcome: { result: { text: 'Привет 😀' } } })
  if (first.state === 'completed' && first.outcome.type === 'mcp:response') first.outcome.result = null
  expect(await journal.pending('one')).toMatchObject([{ outcome: { result: { text: 'Привет 😀' } } }])
})

it('charges UTF-8 payload bytes once across reloads and releases them on acknowledgement', async () => {
  await save()
  const file = await receipt()
  const size = (await fs.stat(file)).size
  const slot = EXECUTOR_LIMITS.resultBytes + 4096
  journal = new McpExecutorJournal(dir)
  for (let i = 0; i < 3; i++) expect((await journal.status('one', 'a')).state).toBe('completed')
  EXECUTOR_LIMITS.bytes = slot + size - 1
  await expect(journal.claim('two', 'b')).rejects.toThrow('journal is full')
  await journal.acknowledge('one', 'a')
  expect(await journal.claim('two', 'b')).toEqual({ state: 'new' })
  await journal.forget('one', 'a')
  EXECUTOR_LIMITS.bytes = 2 * slot
  expect(await journal.claim('two', 'c')).toEqual({ state: 'new' })
})

it('does not serialize any previous task result to admit another request', async () => {
  const result = await save()
  const toJSON = vi.fn(() => ({ text: 'unexpected' }))
  Object.assign(result, { toJSON })
  expect(await journal.claim('two', 'b')).toEqual({ state: 'new' })
  expect(toJSON).not.toHaveBeenCalled()
})

it.each(['taskOwner', 'requestId', 'executorId'])('does not replay a result with a mismatched %s', async field => {
  await save()
  const file = await receipt()
  const data = JSON.parse(await fs.readFile(file, 'utf8'))
  data.outcome[field] = 'other'
  await fs.writeFile(file, JSON.stringify(data))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  journal = new McpExecutorJournal(dir)
  expect(await journal.claim('one', 'a')).toEqual({ state: 'indeterminate' })
  expect(await journal.pending('one')).toEqual([])
})

it('checks only the requested key when status probes encounter missing receipts', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const stat = vi.spyOn(fs, 'stat')
  for (let i = 0; i < 8; i++) expect(await journal.status('one', String(i))).toEqual({ state: 'indeterminate' })
  expect(stat).toHaveBeenCalledTimes(8)
})

it('does not resend a stale in-memory result after a failed refresh', async () => {
  await save()
  const file = await receipt()
  const before = await fs.readFile(file)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await fs.writeFile(file, 'null')
  expect(await journal.status('one', 'a')).toEqual({ state: 'indeterminate' })
  expect(await journal.pending('one')).toEqual([])
  await fs.writeFile(file, before)
  expect(await journal.pending('one')).toMatchObject([{ requestId: 'a' }])
})
