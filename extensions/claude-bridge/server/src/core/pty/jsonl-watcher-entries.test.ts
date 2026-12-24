import { afterEach, expect, it } from 'vitest'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlWatcher } from './jsonl-watcher'

// Read receipts look for the stored prompt row in what the watcher reads. A
// new chat's first prompt is in the FIRST read of its file, not in the tail.
const dirs: string[] = []
const watchers: JsonlWatcher[] = []
afterEach(() => {
  for (const w of watchers.splice(0)) w.stop()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const row = (uuid: string) =>
  JSON.stringify({ type: 'user', uuid, timestamp: new Date().toISOString(), message: { content: uuid } }) + '\n'

it('offers the first read of a file and later appends to onEntries, even with no writable client', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jsonl-entries-'))
  dirs.push(dir)
  const file = join(dir, 'chat.jsonl')
  writeFileSync(file, row('first-prompt'))
  let writable = false
  const w = new JsonlWatcher(
    0,
    () => writable,
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => writable,
  )
  watchers.push(w)
  const seen: string[] = []
  w.onEntries = (entries) => seen.push(...entries.map((e) => (e as { uuid?: string }).uuid ?? ''))
  ;(w as unknown as { filePath: string }).filePath = file
  w.replayAll()
  await new Promise((r) => setTimeout(r, 150))
  expect(seen).toContain('first-prompt')
  writable = true
  await new Promise((r) => setTimeout(r, 300))
  appendFileSync(file, row('second-prompt'))
  for (let i = 0; i < 40 && !seen.includes('second-prompt'); i++) await new Promise((r) => setTimeout(r, 100))
  expect(seen).toContain('second-prompt')
})

// INC-2026-0043: with no client the first batch waits for one, and the queue
// needs the row of each message to send the next.
it('reads on for a waiting queue while no client takes the first batch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jsonl-ahead-'))
  dirs.push(dir)
  const file = join(dir, 'chat.jsonl')
  writeFileSync(file, row('first'))
  let writable = false
  let wanted = true
  const sent: string[] = []
  const ids = (entries: readonly unknown[]) => entries.map((e) => (e as { uuid?: string }).uuid ?? '')
  const w = new JsonlWatcher(
    0,
    (entries: readonly unknown[]) => (writable ? (sent.push(...ids(entries)), true) : false),
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => writable,
  )
  watchers.push(w)
  const seen: string[] = []
  w.onEntries = (entries) => seen.push(...ids(entries))
  w.rowsWanted = () => wanted
  Object.assign(w as unknown as Record<string, unknown>, { filePath: file, history: { mode: 'paged' } })
  w.replayAll()
  await expect.poll(() => seen).toContain('first')
  for (const uuid of ['second', 'third']) {
    appendFileSync(file, row(uuid))
    await expect.poll(() => seen, { timeout: 4000 }).toContain(uuid)
  }
  expect(sent).toEqual([])
  // Nobody waits for rows: the file is left alone until a client comes.
  wanted = false
  await new Promise((r) => setTimeout(r, 400))
  appendFileSync(file, row('fourth'))
  await new Promise((r) => setTimeout(r, 600))
  expect(seen).not.toContain('fourth')
  // The client gets every row once, in order.
  writable = true
  await expect.poll(() => sent, { timeout: 6000 }).toEqual(['first', 'second', 'third', 'fourth'])
})
