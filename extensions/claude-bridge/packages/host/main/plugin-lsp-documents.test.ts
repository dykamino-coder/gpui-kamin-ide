// A plugin language server is told about each file the agent asks on. The host
// keeps a bounded set of open documents: the least recently used one is closed
// on the server (didClose) and its text and diagnostics are released, and
// diagnostics are kept only for documents that are open.
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { LspDocuments } from './plugin-lsp'

it('opens, changes and leaves an unchanged document alone', () => {
  const docs = new LspDocuments(4)
  expect(docs.sync('file:///a', 'one', 'ts').map(n => n.method)).toEqual(['textDocument/didOpen'])
  expect(docs.sync('file:///a', 'one', 'ts')).toEqual([])
  const change = docs.sync('file:///a', 'two', 'ts')
  expect(change).toEqual([{ method: 'textDocument/didChange', params: { textDocument: { uri: 'file:///a', version: 2 }, contentChanges: [{ text: 'two' }] } }])
})

it('closes the least recently used document past the bound and drops its diagnostics', () => {
  const docs = new LspDocuments(2)
  docs.sync('file:///a', 'a', 'ts')
  docs.sync('file:///b', 'b', 'ts')
  docs.setDiagnostics('file:///a', [{ message: 'a' }])
  docs.setDiagnostics('file:///b', [{ message: 'b' }])
  docs.sync('file:///a', 'a', 'ts') // a is used again: b is now the oldest
  const sent = docs.sync('file:///c', 'c', 'ts')
  expect(sent).toEqual([
    { method: 'textDocument/didClose', params: { textDocument: { uri: 'file:///b' } } },
    { method: 'textDocument/didOpen', params: { textDocument: { uri: 'file:///c', languageId: 'ts', version: 3, text: 'c' } } },
  ])
  expect(docs.open).toEqual(['file:///a', 'file:///c'])
  expect(docs.diagnostics('file:///b')).toEqual([])
  expect(docs.diagnostics('file:///a')).toEqual([{ message: 'a' }])
})

it('keeps diagnostics only for open documents, and forgets everything on a restart', () => {
  const docs = new LspDocuments(2)
  docs.setDiagnostics('file:///never-opened', [{ message: 'workspace-wide' }])
  expect(docs.diagnostics('file:///never-opened')).toEqual([])
  docs.sync('file:///a', 'a', 'ts')
  docs.setDiagnostics('file:///a', [{ message: 'a' }])
  docs.clear()
  expect(docs.open).toEqual([])
  expect(docs.diagnostics('file:///a')).toEqual([])
})

it('diagnostics are ready only once the server published for the current content', async () => {
  const docs = new LspDocuments(4)
  docs.sync('file:///a', 'one', 'ts')
  expect(docs.ready('file:///a')).toBe(false)
  const waiting = docs.whenReady('file:///a', 1000)
  docs.setDiagnostics('file:///a', [{ message: 'old' }])
  expect(await waiting).toBe(true)
  expect(docs.diagnostics('file:///a')).toEqual([{ message: 'old' }])
  // Unchanged content: what was published still describes it.
  docs.sync('file:///a', 'one', 'ts')
  expect(docs.ready('file:///a')).toBe(true)
  // Changed content: a publish that names an older version is not the answer.
  docs.sync('file:///a', 'two', 'ts')
  docs.setDiagnostics('file:///a', [{ message: 'stale' }], 1)
  expect(docs.ready('file:///a')).toBe(false)
  docs.setDiagnostics('file:///a', [{ message: 'new' }], 2)
  expect(docs.ready('file:///a')).toBe(true)
  docs.setDiagnostics('file:///a', [{ message: 'late' }], 1)
  docs.setDiagnostics('file:///a', [{ message: 'future' }], 3)
  expect(docs.diagnostics('file:///a')).toEqual([{ message: 'new' }])
})

it('a server that never publishes for the content is reported, not answered with stale diagnostics', async () => {
  const docs = new LspDocuments(4)
  docs.sync('file:///a', 'one', 'ts')
  expect(await docs.whenReady('file:///a', 20)).toBe(false)
  const waiting = docs.whenReady('file:///a', 1000)
  docs.clear()
  expect(await waiting).toBe(false)
})
it('detects same-length edits of large sources and clears outdated diagnostics', () => {
  const docs = new LspDocuments()
  const uri = 'file:///large'
  const content = 'ф'.repeat(64 * 1024)
  docs.sync(uri, content, 'ts')
  docs.setDiagnostics(uri, [{ message: 'first' }], 1)
  expect(docs.sync(uri, content, 'ts')).toEqual([])
  const changed = content.slice(1) + 'я'
  expect(docs.sync(uri, changed, 'ts')).toEqual([{
    method: 'textDocument/didChange',
    params: { textDocument: { uri, version: 2 }, contentChanges: [{ text: changed }] },
  }])
  expect(docs.diagnostics(uri)).toEqual([])
  expect(docs.ready(uri)).toBe(false)
  docs.setDiagnostics(uri, [], 2)
  expect(docs.ready(uri)).toBe(true)
})

it('skips unchanged large file bodies, rechecks access and notices a same-size replacement', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lsp-docs-'))
  const file = path.join(root, 'main.ts')
  const sync = new LspDocuments()
  const read = () => sync.syncFile(file, 'file:///main.ts', 'ts')
  try {
    const large = 'a'.repeat(65536)
    await fsp.writeFile(file, large)
    expect((await read())[0]?.method).toBe('textDocument/didOpen')
    const handle = await fsp.open(file, 'r')
    const body = vi.spyOn(handle, 'readFile')
    vi.spyOn(fsp, 'open').mockResolvedValueOnce(handle)
    expect(await read()).toEqual([])
    expect(body).not.toHaveBeenCalled()
    const st = await fsp.stat(file)
    await fsp.rename(file, file + '.old')
    await expect(read()).rejects.toMatchObject({ code: 'ENOENT' })
    await fsp.writeFile(file, 'b' + large.slice(1))
    await fsp.utimes(file, st.atime, st.mtime)
    expect((await read())[0]?.method).toBe('textDocument/didChange')
  } finally {
    vi.restoreAllMocks()
    await fsp.rm(root, { recursive: true, force: true })
  }
})

it('ignores a delayed publication for a document evicted and reopened at the same URI', () => {
  const docs = new LspDocuments(1)
  const uri = 'file:///a'
  docs.sync(uri, 'first', 'ts')
  docs.sync('file:///b', 'other', 'ts')
  docs.sync(uri, 'second', 'ts')
  docs.setDiagnostics(uri, [{ message: 'stale' }], 1)
  expect(docs.ready(uri)).toBe(false)
  docs.setDiagnostics(uri, [{ message: 'new' }], 3)
  expect(docs.diagnostics(uri)).toEqual([{ message: 'new' }])
})

it('reuses unchanged large content across concurrent requests without skipping access checks', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lsp-parallel-'))
  const file = path.join(root, 'main.ts')
  const docs = new LspDocuments()
  const read = () => docs.syncFile(file, 'file:///main.ts', 'ts')
  try {
    await fsp.writeFile(file, 'a'.repeat(65536))
    await read()
    const handles = await Promise.all([fsp.open(file, 'r'), fsp.open(file, 'r')])
    const reads = handles.map(handle => vi.spyOn(handle, 'readFile'))
    const open = vi.spyOn(fsp, 'open').mockResolvedValueOnce(handles[0]).mockResolvedValueOnce(handles[1])
    expect(await Promise.all([read(), read()])).toEqual([[], []])
    expect(open).toHaveBeenCalledTimes(2)
    for (const body of reads) expect(body).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
    await fsp.rm(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')('refuses non-regular LSP documents', async () => {
  const docs = new LspDocuments()
  await expect(docs.syncFile('/dev/null', 'file:///dev/null', 'ts')).rejects.toThrow(/regular file/)
  expect(docs.open).toEqual([])
})

it('rechecks a cache hit evicted while closing the file handle', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lsp-recheck-'))
  const file = path.join(root, 'main.ts')
  const docs = new LspDocuments(1)
  const read = () => docs.syncFile(file, 'file:///main.ts', 'ts')
  try {
    await fsp.writeFile(file, 'a'.repeat(65536))
    await read()
    const handle = await fsp.open(file, 'r')
    const close = handle.close.bind(handle)
    vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
      await close()
      docs.sync('file:///other.ts', 'other', 'ts')
      await fsp.writeFile(file, 'replacement')
    })
    vi.spyOn(fsp, 'open').mockResolvedValueOnce(handle)
    expect(await read()).toContainEqual(expect.objectContaining({
      method: 'textDocument/didOpen', params: { textDocument: { uri: 'file:///main.ts', version: 3, languageId: 'ts', text: 'replacement' } },
    }))
  } finally {
    vi.restoreAllMocks()
    await fsp.rm(root, { recursive: true, force: true })
  }
})

it('releases only the cancelled diagnostics waiter and its timeout', async () => {
  vi.useFakeTimers()
  try {
    const docs = new LspDocuments()
    const uri = 'file:///shared'
    docs.sync(uri, 'first', 'ts')
    const task = new AbortController()
    const one = docs.whenReady(uri, 5000, task.signal)
    const two = docs.whenReady(uri, 5000)
    task.abort()
    expect(vi.getTimerCount()).toBe(1)
    expect(await one).toBe(false)
    docs.setDiagnostics(uri, [], 1)
    expect(await two).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it.each(['replaced', 'cleared', 'cancelled', 'failed'])('orders overlapping reads when a request is %s', async state => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lsp-overlap-'))
  const file = path.join(root, 'main.ts')
  const uri = 'file:///main.ts'
  const docs = new LspDocuments()
  await fsp.writeFile(file, 'before')
  const handle = await fsp.open(file, 'r')
  const close = handle.close.bind(handle)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let ready!: () => void
  const read = new Promise<void>(resolve => { ready = resolve })
  vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
    await close()
    ready()
    await gate
  })
  vi.spyOn(fsp, 'open').mockResolvedValueOnce(handle)
  const task = new AbortController()
  const first = docs.syncFile(file, uri, 'ts', task.signal)
  try {
    await read
    if (state === 'cleared') docs.clear()
    if (state === 'failed') await expect(docs.syncFile(file + '.missing', uri, 'ts')).rejects.toMatchObject({ code: 'ENOENT' })
    if (state === 'cancelled') task.abort()
    if (state === 'replaced') {
      await fsp.writeFile(file, 'latest')
      expect((await docs.syncFile(file, uri, 'ts'))[0]?.method).toBe('textDocument/didOpen')
      docs.setDiagnostics(uri, [{ message: 'latest' }], 1)
    }
    release()
    if (state === 'failed') {
      expect((await first)[0]?.method).toBe('textDocument/didOpen')
    } else if (state === 'replaced') {
      expect(await first).toEqual([])
      expect(docs.diagnostics(uri)).toEqual([{ message: 'latest' }])
      expect(await docs.syncFile(file, uri, 'ts')).toEqual([])
    } else {
      await expect(first).rejects.toThrow(/abort|closed/i)
      expect(docs.open).toEqual([])
    }
  } finally {
    release()
    await first.catch(() => {})
    vi.restoreAllMocks()
    await fsp.rm(root, { recursive: true, force: true })
  }
})
