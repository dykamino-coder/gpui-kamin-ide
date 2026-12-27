// Pulls in logging, whose proxy needs the reflect polyfill.
import 'reflect-metadata'

import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The original database stays until the compacted file has been opened and
 *  checked, whenever a compaction stops. Real DuckDB in a temp directory. */

let dir = ''
let main = ''
let lc: typeof import('./lifecycle')
let maint: typeof import('./maintenance')
const file = (suffix: string) => `${main}${suffix}`

async function start(): Promise<void> {
  vi.resetModules()
  lc = await import('./lifecycle')
  maint = await import('./maintenance')
}

beforeEach(async () => {
  dir = fs.mkdtempSync(join(tmpdir(), 'compaction-swap-'))
  main = join(dir, 'data', 'proxy.duckdb')
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  await start()
  const db = await lc.getDb()
  await db.run('CREATE TABLE kept (id INTEGER)')
  await db.run('INSERT INTO kept VALUES (7)')
})

afterEach(async () => {
  await lc.closeDb()
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

async function kept(): Promise<number[]> {
  const rows = (await (await lc.getDb()).runAndReadAll('SELECT id FROM kept ORDER BY id')).getRowObjects()
  return rows.map((r) => Number(r.id))
}

/** Damage the compacted file at the moment it takes the database's place. */
function breakSwappedFile(): void {
  const rename = fs.renameSync.bind(fs)
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to)
    if (String(to) === main && String(from) === file('.next')) fs.writeFileSync(main, 'not a database')
  })
}

describe('the original database during a compaction', () => {
  it('comes back when the compacted file does not open', async () => {
    breakSwappedFile()
    expect(await maint.compactDatabase()).toMatchObject({ ok: false })
    expect(await kept()).toEqual([7])
    expect(fs.readdirSync(join(dir, 'data')).filter((name) => !name.endsWith('.wal'))).toEqual(['proxy.duckdb'])

    vi.mocked(fs.renameSync).mockRestore()
    await (await lc.getDb()).run('INSERT INTO kept VALUES (8)')
    expect(await maint.compactDatabase()).toMatchObject({ ok: true })
    expect(await kept()).toEqual([7, 8])
  })

  it('stays when the copy holds fewer rows', async () => {
    const raw = await lc.getDbForMaintenance()
    const run = raw.run.bind(raw)
    const spy = vi.spyOn(raw, 'run').mockImplementation(async (sql, ...args) => {
      const done = await run(sql, ...args)
      if (sql.startsWith('COPY FROM DATABASE')) await run('DELETE FROM clean.kept')
      return done
    })
    expect(await maint.compactDatabase()).toMatchObject({ ok: false, error: 'The compacted copy lost rows of kept' })
    spy.mockRestore()
    expect(await kept()).toEqual([7])
  })
  it.each(['before the compacted file is in place', 'before it was checked'])('survives a stop %s', async (when) => {
    await lc.closeDb()
    fs.copyFileSync(main, file('.old'))
    if (when === 'before it was checked') fs.writeFileSync(main, 'not a database')
    else {
      fs.rmSync(main)
      fs.writeFileSync(file('.next'), 'not a database')
    }
    await start()
    expect(await kept()).toEqual([7])
    expect(fs.existsSync(file('.old'))).toBe(false)
    // Not deleted: it may hold rows written after the compaction.
    expect(fs.existsSync(file('.rejected'))).toBe(true)
  })

  it('goes once the compacted file has been opened and checked at start', async () => {
    await lc.closeDb()
    fs.copyFileSync(main, file('.next'))
    fs.renameSync(main, file('.old'))
    await start()
    expect(await kept()).toEqual([7])
    expect(fs.readdirSync(join(dir, 'data')).filter((name) => !name.endsWith('.wal'))).toEqual(['proxy.duckdb'])
  })

  it('is not replaced by an empty database when it cannot be put back', async () => {
    await lc.closeDb()
    fs.renameSync(main, file('.old'))
    await start()
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('EBUSY: resource busy or locked')
    })
    await expect(lc.getDb()).rejects.toThrow('EBUSY')
    expect(fs.existsSync(main)).toBe(false)
    rename.mockRestore()
    expect(await kept()).toEqual([7])
  })
})

it('does not initiate migration or swap after a failed database probe', async () => {
  await lc.closeDb()
  const legacy = join(dir, 'data', 'proxy.db')
  fs.writeFileSync(legacy, 'old sqlite')
  const before = fs.readFileSync(main)
  const stat = fs.statSync
  let probes = 0
  vi.spyOn(fs, 'statSync').mockImplementation(
    new Proxy(stat, {
      apply(target, self, args) {
        if (String(args[0]) === main && ++probes === 2) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return Reflect.apply(target, self, args)
      },
    }),
  )
  await expect(lc.getDb()).rejects.toThrow('EIO')
  expect(fs.readFileSync(main)).toEqual(before)
  expect(fs.readFileSync(legacy, 'utf8')).toBe('old sqlite')
  expect(await kept()).toEqual([7])
})
