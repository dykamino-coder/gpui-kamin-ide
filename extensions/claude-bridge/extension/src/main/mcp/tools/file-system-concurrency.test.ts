import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { notebookEdit } from './notebook'
import { withFileAccess } from '@kamin/bridge-host/main/mcp/tools/file-access'
import { editFile, readFile, writeFile } from './file-system'
import { clearFileCache } from '@kamin/bridge-host/main/utils/file-read-cache'

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-edits-'))
  file = path.join(dir, 'test.txt')
})
afterEach(() => {
  clearFileCache()
  fs.rmSync(dir, { recursive: true, force: true })
})
const edit = (old: string, replacement: string, signal?: AbortSignal) =>
  editFile({ file_path: file, old_string: old, new_string: replacement }, { signal })
const body = () => fs.readFileSync(file, 'utf8')

it('retains concurrent changes from different calls on the same file', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => 'line [' + i + ']')
  fs.writeFileSync(file, rows.join('\n'))
  const results = await Promise.all(rows.map(row => edit(row, 'edited ' + row)))
  for (const r of results) expect(r.isError).toBeFalsy()
  expect(body()).toBe(rows.map(row => 'edited ' + row).join('\n'))
})

it('lets only one creator claim a missing file', async () => {
  const results = await Promise.all([edit('', 'A'), edit('', 'B')])
  expect(results.filter(r => !r.isError)).toHaveLength(1)
  expect(body()).toBe('A')
})

it('orders Write, relative Edit and Read on the same path, even after a failed edit', async () => {
  const results = await Promise.all([
    writeFile({ file_path: file, content: 'one' }),
    edit('absent', 'bad'),
    editFile({ file_path: './test.txt', old_string: 'one', new_string: 'two' }, { cwd: dir }),
    readFile({ file_path: file }),
    edit('two', 'three'),
  ])
  expect(results.map(r => Boolean(r.isError))).toEqual([false, true, false, false, false])
  expect(results[3]!.content[0]!.text).toBe('1\ttwo')
  expect(body()).toBe('three')
})

it('does not start cancelled edits, writes or reads', async () => {
  const signal = AbortSignal.abort()
  fs.writeFileSync(file, 'one')
  expect((await edit('one', 'bad', signal)).isError).toBe(true)
  expect((await writeFile({ file_path: file, content: 'bad' }, { signal })).isError).toBe(true)
  expect((await readFile({ file_path: file }, { signal })).isError).toBe(true)
  expect(body()).toBe('one')
})

it.each(['\n', '\r\n'])('preserves the line break after deleting only a suffix (%j)', async eol => {
  fs.writeFileSync(file, 'prefix suffix' + eol + 'next')
  expect((await edit(' suffix', '')).isError).toBeFalsy()
  expect(body()).toBe('prefix' + eol + 'next')
})

it('keeps literal dollar signs and curly quotes in single-line edits', async () => {
  fs.writeFileSync(file, 'say “old”\r\nnext')
  expect((await edit('"old"', '"$&"')).isError).toBeFalsy()
  expect(body()).toBe('say “$&”\r\nnext')
})

it('allows parallel readers, orders a queued writer and skips a cancelled edit', async () => {
  fs.writeFileSync(file, 'old')
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const events: string[] = []
  const hold = (target: string, mode: 'read' | 'write') => withFileAccess(target, mode, undefined, async () => {
    events.push(mode)
    await pending
    return { content: [] }
  })
  const first = hold(file, 'read')
  const second = hold(file, 'read')
  const other = hold(file + '.other', 'write')
  const abort = new AbortController()
  const cancelled = edit('old', 'lost', abort.signal)
  const final = edit('old', 'new')
  abort.abort()
  release()
  expect(events).toEqual(['read', 'read', 'write'])
  await Promise.all([first, second, other])
  expect((await cancelled).isError).toBe(true)
  expect((await final).isError).toBeFalsy()
  expect(body()).toBe('new')
})

it('deletes full lines and suffixes independently with mixed line endings', async () => {
  fs.writeFileSync(file, 'end\r\nprefix end\nend\nlast')
  const result = await editFile({ file_path: file, old_string: 'end', new_string: '', replace_all: true })
  expect(result.isError).toBeFalsy()
  expect(body()).toBe('prefix \nlast')
})

it('does not edit a cached version after a same-size file replacement with restored mtime', async () => {
  const stamp = new Date('2025-01-01T12:00:00Z')
  fs.writeFileSync(file, 'before')
  fs.utimesSync(file, stamp, stamp)
  await readFile({ file_path: file })
  fs.writeFileSync(file + '.next', 'second')
  fs.utimesSync(file + '.next', stamp, stamp)
  fs.renameSync(file + '.next', file)
  expect((await edit('before', 'wrong')).isError).toBe(true)
  expect(body()).toBe('second')
})

it('cancels queued file tools before a slow writer finishes without releasing its lock', async () => {
  fs.writeFileSync(file, 'first')
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const holder = withFileAccess(file, 'write', undefined, async () => {
    await pending
    return { content: [] }
  })
  const abort = new AbortController()
  const context = { signal: abort.signal }
  const cancelled = Promise.all([
    readFile({ file_path: file }, context),
    edit('first', 'wrong', abort.signal),
    writeFile({ file_path: file, content: 'wrong' }, context),
    notebookEdit({ notebook_path: file, cell_number: 0, new_source: 'wrong' }, context),
  ])
  const started: string[] = []
  const next = withFileAccess(file, 'write', undefined, async () => {
    started.push('writer')
    return { content: [] }
  })
  abort.abort()
  try {
    const result = await Promise.race([cancelled, new Promise<null>(resolve => setImmediate(resolve, null))])
    expect(result?.map(r => r.content[0]?.text)).toEqual(Array(4).fill('Error: File operation cancelled'))
    expect(started).toEqual([])
  } finally {
    release()
    await Promise.all([holder, cancelled, next])
  }
  expect(started).toEqual(['writer'])
  expect(body()).toBe('first')
})

it('resumes adjacent readers after a waiting writer leaves, keeping the next writer behind both', async () => {
  const log: string[] = []
  const run = (label: string, mode: 'read' | 'write', signal?: AbortSignal) =>
    withFileAccess(file, mode, signal, async () => {
      log.push(label)
      return { content: [] }
    })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const reader = withFileAccess(file, 'read', undefined, async () => {
    await gate
    return { content: [] }
  })
  const abort = new AbortController()
  const removed = run('removed', 'write', abort.signal)
  const second = run('second', 'read')
  const writer = run('writer', 'write')
  const last = run('last', 'read')
  abort.abort()
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(log).toEqual(['second'])
  } finally {
    release()
    await Promise.all([reader, removed, second, writer, last])
  }
  expect(log).toEqual(['second', 'writer', 'last'])
})
