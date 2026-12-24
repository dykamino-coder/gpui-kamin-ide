import 'reflect-metadata'
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'
import { beforeAll, expect, it, vi } from 'vitest'
import { writeTransaction } from './transaction'

let db: DuckDBConnection
beforeAll(async () => {
  db = await (await DuckDBInstance.create(':memory:')).connect()
  await db.run('CREATE TABLE notes (id INTEGER)')
})
const count = async () => Number((await db.runAndReadAll('SELECT count(*) AS n FROM notes')).getRowObjects()[0]!.n)

it('stores all of a write and returns its value', async () => {
  expect(
    await writeTransaction(db, 'test', async () => (await db.run('INSERT INTO notes VALUES (1), (2)'), 'done')),
  ).toBe('done')
  expect(await count()).toBe(2)
})

it('stores nothing of a write that failed, and the next one works', async () => {
  const before = await count()
  const failed = writeTransaction(db, 'test', async () => {
    await db.run('INSERT INTO notes VALUES (3)')
    throw new Error('half way')
  })
  await expect(failed).rejects.toThrow('half way')
  expect(await count()).toBe(before)
  await writeTransaction(db, 'test', () => db.run('INSERT INTO notes VALUES (3)'))
  expect(await count()).toBe(before + 1)
})

it('reports what ended the write, not the rollback that failed after it', async () => {
  const run = vi.fn(async (sql: string) => {
    if (sql === 'ROLLBACK') throw new Error('no transaction')
  })
  const failed = writeTransaction({ run } as unknown as DuckDBConnection, 'test', () =>
    Promise.reject(new Error('disk full')),
  )
  await expect(failed).rejects.toThrow('disk full')
  expect(run.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN', 'ROLLBACK'])
})
