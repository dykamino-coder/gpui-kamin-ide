import 'reflect-metadata'
import { setImmediate as tick } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import * as lifecycle from './lifecycle'
import * as schema from './schema'
import './maintenance'
import { insideStatsWrite, withStatsWrite } from './write-lock'

afterEach(async () => {
  vi.restoreAllMocks()
  await lifecycle.closeDb()
})

it('does not hand out a lease until all connections and the schema are ready', async () => {
  const preparing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const init = schema.initSchema
  vi.spyOn(schema, 'initSchema').mockImplementationOnce(async (conn) => {
    preparing.resolve()
    await release.promise
    await init(conn)
  })
  const first = lifecycle.initStatsDb()
  await preparing.promise
  let admitted = false
  const second = lifecycle.getDbBackground().then(() => {
    admitted = true
  })
  await tick()
  const premature = admitted
  release.resolve()
  await Promise.all([first, second])
  expect(premature).toBe(false)
})

it('drains a pending schema before closing without reopening the database', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const init = schema.initSchema
  const setup = vi.spyOn(schema, 'initSchema').mockImplementationOnce(async (conn) => {
    entered.resolve()
    await release.promise
    await init(conn)
  })
  const opening = lifecycle.initStatsDb()
  await entered.promise
  let closed = false
  const closing = lifecycle.closeDb().then(() => {
    closed = true
  })
  await tick()
  const premature = closed
  release.resolve()
  const [lease] = await Promise.all([opening, closing])
  expect(premature).toBe(false)
  expect(setup).toHaveBeenCalledTimes(1)
  await lease.run('SELECT 1')
  expect(setup).toHaveBeenCalledTimes(2)
})

it('cleans up all partially opened connections and retries a failed schema setup', async () => {
  const setup = vi.spyOn(schema, 'initSchema').mockRejectedValueOnce(new Error('schema unavailable'))
  await expect(lifecycle.initStatsDb()).rejects.toThrow('schema unavailable')
  const db = await lifecycle.getDb()
  expect(setup).toHaveBeenCalledTimes(2)
  await db.run('SELECT 1 FROM session_tokens')
})

it('waits for a leased read before disconnecting and can reopen the same lease', async () => {
  const lease = await lifecycle.getDbByIndex(0)
  const raw = await lifecycle.getDbForMaintenance()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const order: string[] = []
  const run = raw.run.bind(raw)
  vi.spyOn(raw, 'run').mockImplementationOnce(async () => {
    const result = await run('SELECT 1')
    entered.resolve()
    await release.promise
    order.push('read')
    return result
  })
  const read = lease.run('SELECT 1')
  await entered.promise
  const closing = lifecycle.closeDb().then(() => order.push('close'))
  await tick()
  release.resolve()
  await Promise.all([read, closing])
  expect(order).toEqual(['read', 'close'])
  await lease.run('SELECT 2')
})

it('lets a write owner finish between statements before disconnecting the pool', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const order: string[] = []
  const db = await lifecycle.getDbByIndex(0)
  const writing = withStatsWrite(async () => {
    await db.run('BEGIN')
    entered.resolve()
    await release.promise
    await db.run('COMMIT')
    order.push('commit')
  })
  await entered.promise
  const closing = lifecycle.closeDb().then(() => order.push('close'))
  await tick()
  release.resolve()
  await Promise.all([writing, closing])
  expect(order).toEqual(['commit', 'close'])
})

it('requeues work inherited from a writer that already finished', async () => {
  const start = Promise.withResolvers<void>()
  let delayed!: Promise<boolean>
  await withStatsWrite(async () => {
    delayed = start.promise.then(() => insideStatsWrite())
  })
  await tick()
  start.resolve()
  expect(await delayed).toBe(false)
})
