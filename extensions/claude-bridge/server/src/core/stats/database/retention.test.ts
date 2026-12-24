// The nightly retention on a real DuckDB file: the CLI telemetry older versions
// stored leaves by its age, rows inside the period and other history stay.
import 'reflect-metadata'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

let dir = ''
let lifecycle: typeof import('./lifecycle')
let maintenance: typeof import('./maintenance')

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'retention-db-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lifecycle = await import('./lifecycle')
  maintenance = await import('./maintenance')
  await lifecycle.initStatsDb()
})
afterAll(async () => {
  await lifecycle.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()

it('removes stored metrics and events after 30 days, once, and nothing else', async () => {
  const db = await lifecycle.getDb()
  for (const days of [400, 31, 29, 0]) {
    const at = daysAgo(days)
    await db.run(`INSERT INTO otel_metrics (metric_name, value, timestamp) VALUES (?, 1, ?)`, [`m${days}`, at])
    await db.run(`INSERT INTO otel_events (event_name, timestamp) VALUES (?, ?)`, [`e${days}`, at])
    await db.run(`INSERT INTO requests (id, timestamp, endpoint, plugin_id) VALUES (?, ?, '/v1/messages', 'p')`, [
      `r${days}`,
      at,
    ])
  }
  const names = async (column: string, table: string) =>
    (await db.runAndReadAll(`SELECT ${column} AS name FROM ${table} ORDER BY timestamp`))
      .getRowObjects()
      .map((row) => row.name)

  expect(await maintenance.runRetention()).toEqual({ otelEventsDeleted: 2, otelMetricsDeleted: 2, apiErrorsDeleted: 0 })
  expect(await names('metric_name', 'otel_metrics')).toEqual(['m29', 'm0'])
  expect(await names('event_name', 'otel_events')).toEqual(['e29', 'e0'])
  expect(await names('id', 'requests')).toEqual(['r400', 'r31', 'r29', 'r0'])
  expect(await maintenance.runRetention()).toEqual({ otelEventsDeleted: 0, otelMetricsDeleted: 0, apiErrorsDeleted: 0 })
})
