// The file and the lines that go with a message.
import { expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ editor: undefined as unknown, asked: new Map<string, () => unknown>() }))
vi.mock('vscode', () => ({
  window: {
    get activeTextEditor() { return f.editor },
    onDidChangeActiveTextEditor: () => ({ dispose() {} }),
    onDidChangeTextEditorSelection: () => ({ dispose() {} }),
  },
}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { handle: (name: string, run: () => unknown) => { f.asked.set(name, run) } } }))

import { installEditorContext } from './editor-context'

const range = (from: [number, number], to: [number, number]) => ({
  start: { line: from[0], character: from[1] }, end: { line: to[0], character: to[1] },
})

it('names the lines that have something selected', () => {
  installEditorContext({ broadcast: () => {} } as never)
  const lines = (selection: unknown, scheme = 'file') => {
    f.editor = { selection, document: { uri: { scheme, fsPath: 'C:\\p\\a.ts' }, getText: () => 'text' } }
    const seen = f.asked.get('get-editor-selection')!() as { startLine: number; endLine: number } | null
    return seen && [seen.startLine, seen.endLine]
  }
  expect(lines(range([3, 0], [6, 0]))).toEqual([4, 6])
  expect(lines(range([3, 0], [6, 1]))).toEqual([4, 7])
  expect(lines(range([3, 0], [3, 0]))).toEqual([4, 4])
  expect(lines(range([3, 0], [3, 0]), 'untitled')).toBeNull()
})