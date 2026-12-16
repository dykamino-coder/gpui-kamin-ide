import { testDirectory } from '../../../test-support/test-directory.mts'
// Real file I/O and production limits; logical time, no user commands or account.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copyFileSync, promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { McpTaskStore, TASK_LIMITS } from './mcp-task-store'
import { writeTaskHistory } from '../../../test-support/task-history'

let directory: string
let clock: number
let store: McpTaskStore
const limits = { ...TASK_LIMITS }
beforeEach(async () => {
  vi.useFakeTimers()
  directory = await testDirectory(path.join(os.tmpdir(), 'kamin-retention-contract-'))
  clock = Date.now()
  store = new McpTaskStore(directory, () => clock)
})
afterEach(async () => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  Object.assign(TASK_LIMITS, limits)
  if (!directory.startsWith(path.join(os.tmpdir(), 'kamin-retention-contract-')))
    throw new Error('Unexpected directory')
  await fs.rm(directory, { recursive: true, force: true })
})

it('recovers 5,000 randomly dated issued results with bounded comparisons and no live index copying', async () => {
  const count = 5000
  TASK_LIMITS.retained = count + 2
  TASK_LIMITS.perOwner = count + 2
  const tasks = Array.from({ length: count }, (_, i) => ({
    taskId: randomUUID(),
    owner: 'owner-' + (i % 7),
    toolName: 'Bash',
    input: {},
    status: 'completed',
    createdAt: new Date(clock - count + i).toISOString(),
    lastUpdatedAt: new Date(clock).toISOString(),
    ttlMs: TASK_LIMITS.ttlMs,
    resultIssuedAt: new Date(clock - count + i).toISOString(),
    result: { content: [{ type: 'text', text: 'issued' }] },
  }))
  // Fixed Fisher-Yates order: neither directory order nor owner order is chronological.
  let seed = 1407
  const shuffled = [...tasks]
  for (let i = count - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const j = seed % (i + 1)
    ;[shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]
  }
  const files = new Map(shuffled.map((task) => [path.join(directory, task.taskId + '.json'), JSON.stringify(task)]))
  vi.spyOn(fs, 'readdir').mockResolvedValue(shuffled.map((task) => task.taskId + '.json') as never)
  vi.spyOn(fs, 'stat').mockImplementation(
    async (file) => ({ size: Buffer.byteLength(files.get(String(file))!) }) as never,
  )
  vi.spyOn(fs, 'readFile').mockImplementation(async (file) => files.get(String(file)) as never)
  const compare = String.prototype.localeCompare
  let comparisons = 0
  String.prototype.localeCompare = function (other) {
    comparisons++
    return compare.call(this, other)
  }
  try {
    await store.get(tasks[0]!.owner, tasks[0]!.taskId)
  } finally {
    String.prototype.localeCompare = compare
  }
  expect(comparisons).toBeLessThan(count * Math.ceil(Math.log2(count)) * 4)
  const issued = (store as unknown as { issued: { keys(): IterableIterator<string> } }).issued
  expect([...issued.keys()]).toEqual(tasks.map((task) => task.taskId))
  // A backwards clock may insert in the middle; no iterator over the retained
  // index is allowed just to insert one record (the reviewed Map spread did so).
  let copied = 0
  const iterate = Map.prototype[Symbol.iterator]
  vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function* (this: Map<unknown, unknown>) {
    for (const entry of iterate.call(this)) {
      copied++
      yield entry
    }
    return undefined
  })
  clock -= count / 2
  const fresh = await store.create('fresh-owner', 'Bash', {}, { durable: false })
  await store.settle(fresh.owner, fresh.taskId, 'fresh')
  await store.issue(fresh.owner, fresh.taskId)
  expect(copied).toBe(0)
  expect([...issued.keys()].indexOf(fresh.taskId)).toBe(count / 2 + 1)
})

it.each(
  [200, 2000].flatMap((count) => ['owner-count', 'global-count', 'bytes'].map((pressure) => ({ count, pressure }))),
)('bounds admission visits with $count owner and foreign records under $pressure', async ({ count, pressure }) => {
  TASK_LIMITS.perOwner = count + 2
  TASK_LIMITS.retained = 2 * count + 3
  for (let index = 0; index < count; index++) {
    const task = await store.create('owner', 'Bash', {}, { durable: false })
    await store.settle('owner', task.taskId, 'done')
    if (index === count - 1) {
      await store.issue('owner', task.taskId)
    }
    const foreign = await store.create('foreign', 'Bash', {}, { durable: false })
    await store.settle('foreign', foreign.taskId, 'unread foreign result')
  }
  // Count actual iterator visits, rather than wall time on the shared machine.
  let visits = 0
  const records = (store as unknown as { records: Map<string, unknown> }).records
  const values = records.values.bind(records)
  const keys = records.keys.bind(records)
  vi.spyOn(records, 'values').mockImplementation(function* () {
    for (const value of values()) {
      visits++
      yield value
    }
    return undefined
  })
  vi.spyOn(records, 'keys').mockImplementation(function* () {
    for (const key of keys()) {
      visits++
      yield key
    }
    return undefined
  })
  const get = records.get.bind(records)
  vi.spyOn(records, 'get').mockImplementation((key) => {
    visits++
    return get(key)
  })
  await store.create('owner', 'Bash', {}, { durable: false })
  expect(visits).toBeLessThanOrEqual(8)
  visits = 0
  if (pressure === 'owner-count') TASK_LIMITS.perOwner = count
  if (pressure === 'global-count') TASK_LIMITS.retained = 2 * count + 1
  if (pressure === 'bytes') TASK_LIMITS.bytes = (store as unknown as { bytes: number }).bytes + 1
  const admission = store.create('owner', 'Bash', {}, { durable: false })
  if (pressure === 'bytes') await expect(admission).rejects.toThrow()
  else await admission
  expect(visits).toBeLessThanOrEqual(2 * count + 4)
})

it.each(
  ['bytes', 'global-count', 'owner-count'].flatMap((pressure) =>
    [false, true].map((restart) => ({ pressure, restart })),
  ),
)(
  'evicts issued background bodies in the exhausted scope: $pressure restart=$restart',
  async ({ pressure, restart }) => {
    const first = await store.create('first', 'Bash', { run_in_background: true })
    const second = await store.create('second', 'Bash', { run_in_background: true })
    const unread = await store.create('unread', 'Bash', { run_in_background: true })
    for (const task of [first, second, unread]) await store.settle(task.owner, task.taskId, 'output'.repeat(8000))
    // Issuance order deliberately differs from creation and directory order.
    await store.issue(second.owner, second.taskId)
    clock++
    await store.issue(first.owner, first.taskId)
    if (restart) store = new McpTaskStore(directory, () => clock)
    await store.get(unread.owner, unread.taskId) // load the recovered index
    if (pressure === 'bytes')
      TASK_LIMITS.bytes =
        (store as unknown as { bytes: number }).bytes + TASK_LIMITS.resultBytes + TASK_LIMITS.inputBytes + 8191
    if (pressure === 'global-count') TASK_LIMITS.retained = 3
    if (pressure === 'owner-count') TASK_LIMITS.perOwner = 1
    const owner = pressure === 'owner-count' ? first.owner : 'new-conversation'
    await expect(store.create(owner, 'Bash', {})).resolves.toMatchObject({ status: 'working' })
    expect(await store.get(unread.owner, unread.taskId)).toMatchObject({ result: { content: expect.any(Array) } })
    const evicted = pressure === 'owner-count' ? first : second
    const retained = pressure === 'owner-count' ? second : first
    expect(await store.get(evicted.owner, evicted.taskId)).toBeUndefined()
    expect(await store.get(retained.owner, retained.taskId)).toMatchObject({ result: { content: expect.any(Array) } })
  },
)

it.each(['unread', 'delivered'] as const)('protects client issuance across restart after %s', async (boundary) => {
  const task = await store.create('owner', 'Bash', {})
  await store.settle('owner', task.taskId, 'factual output')
  await store.get('owner', task.taskId)
  if (boundary === 'delivered') await store.issue('owner', task.taskId)
  store = new McpTaskStore(directory, () => clock)
  TASK_LIMITS.perOwner = 1
  await store.create('owner', 'Bash', {})
  expect(await store.get('owner', task.taskId)).toEqual(
    boundary === 'unread' ? expect.objectContaining({ status: 'completed' }) : undefined,
  )
})

it.each(['result-first', 'cancel-first', 'restart-first'] as const)(
  'releases uncertain active quota without fabricating an outcome: %s',
  async (order) => {
    TASK_LIMITS.activePerOwner = 1
    const task = await store.create('owner', 'Bash', {})
    await store.update('owner', task.taskId, (record) => {
      record.delivery = { executorId: 'executor', accepted: true, uncertain: true }
      record.delivered = true
      record.status = 'indeterminate'
    })
    if (order === 'restart-first') store = new McpTaskStore(directory, () => clock)
    const next = await store.create('owner', 'Bash', {})
    expect(next.status).toBe('working')
    expect((await store.get('owner', task.taskId))?.status).toBe('indeterminate')
    if (order === 'cancel-first')
      await store.update('owner', task.taskId, (record) => {
        record.cancelRequested = true
      })
    await store.settle('owner', task.taskId, 'successful effect', undefined, 'executor')
    await store.update('owner', task.taskId, (record) => {
      record.status = 'cancelled'
    })
    expect(await store.get('owner', task.taskId)).toMatchObject({
      status: 'completed',
      result: { content: [{ text: 'successful effect' }] },
    })
  },
)

it('retries expired settled-reservation deletion without requiring restart', async () => {
  const task = await store.create('owner', 'Bash', {})
  await store.settle('owner', task.taskId, 'done')
  const unlink = fs.unlink.bind(fs)
  const fault = vi.spyOn(fs, 'unlink').mockImplementation(async (file) => {
    if (String(file).endsWith('.settled')) throw Object.assign(new Error('temporary EIO'), { code: 'EIO' })
    return unlink(file)
  })
  clock += TASK_LIMITS.ttlMs
  expect(await store.get('owner', task.taskId)).toBeUndefined()
  expect((await fs.readdir(directory)).some((name) => name.endsWith('.settled'))).toBe(true)
  fault.mockRestore()
  expect(await store.get('owner', task.taskId)).toBeUndefined()
  expect(await fs.readdir(directory)).toEqual([])
})

it.each(
  (['owner-count', 'global-count', 'bytes'] as const).flatMap((pressure) =>
    [false, true].map((durable) => ({ pressure, durable })),
  ),
)(
  'reclaims only issued results through 301 commands under $pressure pressure (durable=$durable)',
  async ({ pressure, durable }) => {
    if (pressure === 'global-count') TASK_LIMITS.retained = 8
    if (pressure === 'bytes') TASK_LIMITS.bytes = 2 * (TASK_LIMITS.resultBytes + TASK_LIMITS.inputBytes + 8192)
    const unread = await store.create('owner', 'Bash', {})
    await store.settle('owner', unread.taskId, 'must remain readable')
    const issued: string[] = []
    const issueCommand = async () => {
      clock++
      const task = await store.create('owner', 'Bash', {}, { durable })
      issued.push(task.taskId)
      await store.settle('owner', task.taskId, pressure === 'bytes' ? 'x'.repeat(TASK_LIMITS.resultBytes / 2) : 'done')
      await store.issue('owner', task.taskId)
    }
    if (durable) {
      await issueCommand()
      const sample = (await store.get('owner', issued[0]!))!
      // Historical state uses the actual issued record format. Hundreds of
      // serial fsyncs benchmark the host disk rather than retention policy.
      const history = Array.from({ length: 299 }, () => ({
        ...sample,
        taskId: randomUUID(),
        createdAt: new Date(++clock).toISOString(),
        resultIssuedAt: new Date(clock).toISOString(),
      }))
      issued.push(...history.map((task) => task.taskId))
      await writeTaskHistory(directory, history)
      store = new McpTaskStore(directory, () => clock)
      await issueCommand()
    } else {
      // Exercise every admission/settlement/issuance transition too, without
      // fixture disk latency. Durable recovery is exercised above.
      for (let i = 0; i < 301; i++) await issueCommand()
    }
    expect((await store.get('owner', unread.taskId))?.result?.content).toEqual([
      { type: 'text', text: 'must remain readable' },
    ])
    expect(await store.get('owner', issued[0]!)).toBeUndefined()
    if (durable) store = new McpTaskStore(directory, () => clock)
    await expect(store.create('owner', 'Bash', {})).resolves.toHaveProperty('status', 'working')
    expect((await store.get('owner', issued.at(-1)!))?.status).toBe('completed')
  },
  60_000,
)

it.each(['completed', 'failed', 'cancel-requested'] as const)(
  'preserves unread %s outcomes through actual owner pressure, restart and TTL',
  async (status) => {
    const first = await store.create('owner', 'Bash', {})
    if (status === 'cancel-requested')
      await store.update('owner', first.taskId, (t) => {
        t.cancelRequested = true
      })
    await store.settle(
      'owner',
      first.taskId,
      'unread original output',
      status === 'failed' ? 'original denial' : undefined,
    )
    const later = await store.create('owner', 'Bash', {})
    const settled = (await store.settle('owner', later.taskId, 'later output'))!
    await writeTaskHistory(
      directory,
      Array.from({ length: TASK_LIMITS.perOwner - 2 }, () => ({
        ...settled,
        taskId: randomUUID(),
        createdAt: new Date(++clock).toISOString(),
      })),
    )
    store = new McpTaskStore(directory, () => clock)
    await expect(store.create('owner', 'Bash', {})).resolves.toHaveProperty('taskId')
    store = new McpTaskStore(directory, () => clock)
    const before = await store.get('owner', first.taskId)
    expect(before?.status).toBe(status === 'cancel-requested' ? 'completed' : status)
    if (status !== 'failed') expect(before?.result?.content).toEqual([{ type: 'text', text: 'unread original output' }])
    if (status === 'failed') expect(before?.error?.message).toBe('original denial')
    expect(await store.settle('owner', first.taskId, 'duplicate must not replace output')).toEqual(before)
    expect(await store.get('other', first.taskId)).toBeUndefined()
    clock = Date.parse(first.createdAt) + first.ttlMs - 1
    expect(await store.get('owner', first.taskId)).toEqual(before)
    clock++
    expect(await store.get('owner', first.taskId)).toBeUndefined()
    await expect(store.create('owner', 'Bash', {})).resolves.toHaveProperty('taskId')
  },
  60_000,
)

it('preserves the first unread result at the actual global retained limit', async () => {
  const first = await store.create('owner-0', 'PowerShell', {})
  const settled = (await store.settle('owner-0', first.taskId, 'result-0'))!
  // Seed historical records from the real persisted shape. Filling the fixture
  // through create/settle performs 4096 serial durable flushes, exceeding the
  // test deadline on a busy disk. Keep real I/O and the production limit, then
  // exercise admission and settlement across the final capacity boundary.
  const history = Array.from({ length: TASK_LIMITS.retained - 2 }, (_, index) => ({
    ...settled,
    taskId: randomUUID(),
    owner: 'owner-' + ((index + 1) % 20),
  }))
  await writeTaskHistory(directory, history)
  expect((await fs.readdir(directory)).filter((name) => name.endsWith('.json'))).toHaveLength(TASK_LIMITS.retained - 1)
  store = new McpTaskStore(directory, () => clock)
  const lastOwner = 'owner-' + ((TASK_LIMITS.retained - 1) % 20)
  const last = await store.create(lastOwner, 'PowerShell', {})
  await store.settle(lastOwner, last.taskId, 'last result')
  await expect(store.create('fresh', 'Bash', {})).resolves.toHaveProperty('taskId')
  const release = await store.acquireInline('fresh')
  release()
  store = new McpTaskStore(directory, () => clock)
  expect((await store.get('owner-0', first.taskId))?.result?.content).toEqual([{ type: 'text', text: 'result-0' }])
  expect((await store.get(lastOwner, last.taskId))?.result?.content).toEqual([{ type: 'text', text: 'last result' }])
  expect((await fs.readdir(directory)).filter((name) => name.endsWith('.json'))).toHaveLength(TASK_LIMITS.retained + 1)
}, 60_000)

it('reserves worst-case terminal bytes across restart so admitted results can settle', async () => {
  TASK_LIMITS.bytes = 2 * (TASK_LIMITS.resultBytes + TASK_LIMITS.inputBytes + 8192)
  const command = 'x'.repeat(TASK_LIMITS.inputBytes - 100)
  const a = await store.create('a', 'Bash', { command })
  const b = await store.create('b', 'PowerShell', { command })
  store = new McpTaskStore(directory, () => clock)
  await expect(store.create('c', 'Bash', {})).rejects.toMatchObject({
    reason: 'retained_bytes',
  })
  const output = 'y'.repeat(TASK_LIMITS.resultBytes - 100)
  await store.settle('a', a.taskId, output)
  await store.settle('b', b.taskId, output)
  store = new McpTaskStore(directory, () => clock)
  expect((await store.get('a', a.taskId))?.result?.content).toEqual([{ type: 'text', text: output }])
  expect((await store.get('b', b.taskId))?.result?.content).toEqual([{ type: 'text', text: output }])
})

it('keeps confirmed cancellation metadata after releasing output and restarting', async () => {
  const task = await store.create('owner', 'Bash', {})
  await store.update('owner', task.taskId, (record) => {
    record.cancelRequested = true
  })
  await store.settle('owner', task.taskId, {
    isError: true,
    cancelled: true,
    content: [{ type: 'text', text: 'partial output' }],
  })
  await store.issue('owner', task.taskId, true)
  store = new McpTaskStore(directory, () => clock)
  const commands = await store.commands('owner')
  expect(commands).toHaveLength(1)
  for (const record of [await store.get('owner', task.taskId), ...commands]) {
    expect(record).toMatchObject({ status: 'cancelled', result: { isError: true, cancelled: true } })
    expect(record?.result).not.toHaveProperty('content')
  }
})

it('keeps terminal payloads out of the RAM projection and preserves them when history is cleared', async () => {
  const task = await store.create('owner', 'Bash', {})
  await store.settle('owner', task.taskId, {
    exitCode: 0,
    content: [{ type: 'text', text: 'kept on disk' }],
  })
  const read = vi.spyOn(fs, 'readFile')
  expect((await store.commands('owner'))[0]?.result).toEqual({
    isError: undefined,
    exitCode: 0,
  })
  expect(read).not.toHaveBeenCalled()
  expect((await store.get('owner', task.taskId))?.result?.content).toEqual([{ type: 'text', text: 'kept on disk' }])
  expect(read).toHaveBeenCalledTimes(1)
  await store.clearCommands('owner')
  store = new McpTaskStore(directory, () => clock)
  expect(await store.commands('owner')).toEqual([])
  expect((await store.get('owner', task.taskId))?.result?.content).toEqual([{ type: 'text', text: 'kept on disk' }])
})

it('counts ordinary leases with durable work and releases them idempotently', async () => {
  Object.assign(TASK_LIMITS, { active: 3, activePerOwner: 2 })
  await store.create('a', 'Bash', {})
  const releaseA = await store.acquireInline('a')
  await expect(store.create('a', 'Bash', {})).rejects.toMatchObject({
    reason: 'active_owner',
  })
  await expect(store.acquireInline('a')).rejects.toMatchObject({
    reason: 'active_owner',
  })
  const releaseB = await store.acquireInline('b')
  await expect(store.create('c', 'Bash', {})).rejects.toMatchObject({
    reason: 'active_global',
  })
  releaseA()
  releaseA()
  await expect(store.create('c', 'Bash', {})).resolves.toHaveProperty('taskId')
  releaseB()
})

it('retains other results and an unsettled record through a failed atomic write', async () => {
  const old = await store.create('owner', 'Bash', {})
  await store.settle('owner', old.taskId, 'old output')
  const next = await store.create('owner', 'Bash', {})
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('synthetic write failure'))
  await expect(store.settle('owner', next.taskId, 'next output')).rejects.toThrow('synthetic write failure')
  expect((await store.get('owner', next.taskId))?.status).toBe('working')
  expect((await store.get('owner', old.taskId))?.result?.content).toEqual([{ type: 'text', text: 'old output' }])
  expect((await store.settle('owner', next.taskId, 'next output'))?.status).toBe('completed')
})

it.each(['expiry', 'issued-eviction', 'confirmed-before-eviction'] as const)(
  'reconciles lost executor acknowledgements through %s and restart',
  async (boundary) => {
    TASK_LIMITS.perOwner = 1
    const task = await store.create('owner', 'Bash', {})
    const send = vi.fn()
    await store.offer('owner', task.taskId, 'executor', send)
    expect(send).toHaveBeenCalledOnce()
    await store.settle('owner', task.taskId, 'factual success', undefined, 'executor')
    expect(await store.acknowledgeOutcome('other', task.taskId, 'executor')).toBe(false)
    expect(await store.acknowledgeOutcome('owner', task.taskId, 'other')).toBe(false)
    if (boundary === 'confirmed-before-eviction')
      expect(await store.acknowledgeOutcome('owner', task.taskId, 'executor')).toBe(true)
    if (boundary === 'expiry') clock += task.ttlMs
    else {
      await store.issue('owner', task.taskId)
      await store.create('owner', 'Bash', {})
    }
    expect(await store.get('owner', task.taskId)).toBeUndefined()
    store = new McpTaskStore(directory, () => clock)
    expect(await store.acknowledgesRetired('owner', task.taskId, 'executor')).toBe(
      boundary !== 'confirmed-before-eviction',
    )
    expect(await store.acknowledgesRetired('other', task.taskId, 'executor')).toBe(false)
    expect(await store.acknowledgesRetired('owner', task.taskId, 'other')).toBe(false)
    await store.offer('owner', task.taskId, 'executor', send)
    expect(send).toHaveBeenCalledOnce()
    expect(await store.acknowledgeOutcome('owner', task.taskId, 'executor')).toBe(true)
    store = new McpTaskStore(directory, () => clock)
    expect(await store.acknowledgesRetired('owner', task.taskId, 'executor')).toBe(false)
    expect(await store.acknowledgeOutcome('owner', task.taskId, 'executor')).toBe(true)
  },
)

it.each([false, true])('recovers a pre-upgrade unoffered task for a main host (send=%s)', async (sent) => {
  const task = await store.create('owner', 'Bash', { command: 'synthetic command' })
  store = new McpTaskStore(directory, () => clock)
  const send = vi.fn(() => sent)
  await store.offerLegacy('owner', task.taskId, send)
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ taskId: task.taskId, owner: 'owner', input: { command: 'synthetic command' } }),
  )
  store = new McpTaskStore(directory, () => clock)
  expect(await store.get('owner', task.taskId)).toMatchObject({ delivered: sent })
  await store.offerLegacy('owner', task.taskId, send)
  expect(send).toHaveBeenCalledTimes(sent ? 1 : 2)
  await store.settle('owner', task.taskId, 'main host fact')
  expect((await store.get('owner', task.taskId))?.result?.content).toEqual([{ type: 'text', text: 'main host fact' }])
})

it('resolves a legacy offer interrupted between its record and its send as indeterminate at once', async () => {
  const task = await store.create('owner', 'Bash', { command: 'synthetic command' })
  const crashed = await testDirectory(path.join(os.tmpdir(), 'kamin-retention-contract-'))
  try {
    // The disk image at the moment of the send is what a process killed
    // before the send left behind.
    await store.offerLegacy('owner', task.taskId, () => {
      copyFileSync(path.join(directory, `${task.taskId}.json`), path.join(crashed, `${task.taskId}.json`))
      return true
    })
    const recovered = new McpTaskStore(crashed, () => clock)
    expect(await recovered.get('owner', task.taskId)).toMatchObject({ delivered: true, status: 'indeterminate' })
    const send = vi.fn(() => true)
    await recovered.offerLegacy('owner', task.taskId, send)
    expect(send).not.toHaveBeenCalled()
    // A completed send is an ordinary delivered task after restart.
    store = new McpTaskStore(directory, () => clock)
    expect(await store.get('owner', task.taskId)).toMatchObject({ delivered: true, status: 'working' })
  } finally {
    await fs.rm(crashed, { recursive: true, force: true })
  }
})

it.each(['working', 'indeterminate'] as const)(
  'never fabricates a persisted outcome acknowledgement at the unresolved %s TTL boundary',
  async (status) => {
    const task = await store.create('owner', 'Bash', {})
    await store.offer('owner', task.taskId, 'executor', () => {})
    await store.update('owner', task.taskId, (record) => {
      record.status = status
    })
    clock += task.ttlMs
    if (status === 'working') expect((await store.get('owner', task.taskId))?.status).toBe('working')
    else expect(await store.get('owner', task.taskId)).toBeUndefined()
    store = new McpTaskStore(directory, () => clock)
    expect(await store.acknowledgesRetired('owner', task.taskId, 'executor')).toBe(false)
  },
)
