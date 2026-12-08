// A plugin language server is told about each file the agent asks on. The host
// keeps a bounded set of open documents: the least recently used one is closed
// on the server (didClose) and its text and diagnostics are released, and
// diagnostics are kept only for documents that are open.
import { expect, it } from 'vitest'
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
    { method: 'textDocument/didOpen', params: { textDocument: { uri: 'file:///c', languageId: 'ts', version: 1, text: 'c' } } },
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