import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MCP_TOOLS } from '@kamin/bridge-contracts/mcp-tools'
import { clearFileCache, readTextCached } from '@kamin/bridge-host/main/utils/file-read-cache'
import { notebookEdit } from '@kamin/bridge-host/main/mcp/tools/notebook'
import { editFile, readFile } from '@kamin/bridge-host/main/mcp/tools/file-system'

let dir: string
let file: string
const cells = ['first', 'second'].map(id => ({
  id, cell_type: 'code', metadata: {}, source: [id + ' source'], outputs: [], execution_count: 1,
}))
const original = JSON.stringify({ cells, nbformat: 4, nbformat_minor: 5, metadata: { name: 'A' } })
const reader = { fileOwner: 'notebook-test' }
const observe = () => readFile({ file_path: file }, reader)
const edit = (input: Record<string, unknown>, signal?: AbortSignal) =>
  notebookEdit({ notebook_path: file, ...input }, { ...reader, signal })
const content = () => fs.readFileSync(file, 'utf8')
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-nb-'))
  file = path.join(dir, 'пример.ipynb')
  fs.writeFileSync(file, original)
})
afterEach(() => {
  vi.restoreAllMocks()
  clearFileCache()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('offers both selectors and does not require replacement text for delete', () => {
  const schema = MCP_TOOLS.find(t => t.name === 'NotebookEdit')!.inputSchema
  expect(schema.required).toEqual(['notebook_path'])
  expect(schema.properties).toMatchObject({ cell_number: { type: 'integer', minimum: 0 } })
})

it('returns the stable ID needed for editing and preserves the UTF-8 BOM', async () => {
  fs.writeFileSync(file, '\ufeff' + original)
  const result = await observe()
  expect(result.content[0]?.text).toContain('id=second')
  expect((await edit({ cell_id: 'second', new_source: '🌍' })).isError).toBeFalsy()
  expect(content().startsWith('\ufeff')).toBe(true)
  expect(JSON.parse(content().slice(1)).cells[1].source).toEqual(['🌍'])
})

it('serializes inserts with other file tools and returns every inserted cell with a unique id', async () => {
  await observe()
  const text = Array.from({ length: 12 }, (_, i) => 'текст ' + i)
  const results = await Promise.all([
    ...text.map(new_source => edit({ edit_mode: 'insert', cell_type: 'markdown', new_source })),
    editFile({ file_path: file, old_string: 'first source', new_string: 'updated' }),
    readFile({ file_path: file }),
  ])
  for (const r of results) expect(r.isError).toBeFalsy()
  expect(results.at(-1)?.content[0]?.text).toContain('updated')
  const nb = JSON.parse(content())
  expect(nb.cells.slice(2).map((c: typeof cells[number]) => c.source.join(''))).toEqual(text)
  const ids = nb.cells.map((c: typeof cells[number]) => c.id)
  expect(new Set(ids).size).toBe(text.length + 2)
  for (const id of ids) expect(id).toMatch(/^[\w-]{1,64}$/)
})

it('keeps metadata and removes code-only fields when changing type', async () => {
  await observe()
  expect((await edit({ cell_number: 0, new_source: '# md', cell_type: 'markdown' })).isError).toBeFalsy()
  expect(JSON.parse(content()).cells[0]).toEqual({ id: 'first', metadata: {}, cell_type: 'markdown', source: ['# md'] })
  expect((await edit({ cell_id: 'second', edit_mode: 'delete' })).isError).toBeFalsy()
  expect(JSON.parse(content()).cells).toHaveLength(1)
})

it.each([
  { cell_number: 0.9, edit_mode: 'delete' },
  { cell_number: 0, cell_id: 'second', edit_mode: 'delete' },
  { cell_number: '1', edit_mode: 'insert', new_source: 'x', cell_type: 'code' },
  { cell_id: 'first', cell_type: 'bad', new_source: 'x' },
])('rejects invalid selectors or types without rewriting %j', async input => {
  expect((await edit(input)).isError).toBe(true)
  expect(content()).toBe(original)
})

it('refuses an ambiguous id', async () => {
  const duplicate = original.replace('"second"', '"first"')
  fs.writeFileSync(file, duplicate)
  await observe()
  expect((await edit({ cell_id: 'first', edit_mode: 'delete' })).isError).toBe(true)
  expect(content()).toBe(duplicate)
})

it('does not replace invalid bytes in unrelated metadata', async () => {
  const bytes = Buffer.from(original)
  bytes[original.lastIndexOf('A')] = 0xff
  fs.writeFileSync(file, bytes)
  expect((await edit({ cell_id: 'first', new_source: 'x' })).isError).toBe(true)
  expect(fs.readFileSync(file)).toEqual(bytes)
})

it('does not save after cancellation', async () => {
  expect((await edit({ cell_id: 'first', edit_mode: 'delete' }, AbortSignal.abort())).isError).toBe(true)
  expect(content()).toBe(original)
})

it('does not overwrite a concurrent external change', async () => {
  await observe()
  const open = fsp.open
  vi.spyOn(fsp, 'open').mockImplementation(async (name, flags, mode) => {
    if (flags === 'r+') fs.writeFileSync(file, 'external')
    return open(name, flags, mode)
  })
  expect((await edit({ cell_id: 'first', new_source: 'x' })).isError).toBe(true)
  expect(content()).toBe('external')
})

it('shares rendered reads without confusing JSON with the rendered notebook or sharing response objects', async () => {
  const open = vi.spyOn(fsp, 'open')
  const read = observe
  const results = await Promise.all(Array.from({ length: 8 }, read))
  for (const r of results) expect(r.content[0]?.text).toContain('id=first')
  results[0]!.content[0]!.text = 'mutated'
  expect((await read()).content[0]?.text).toContain('first source')
  expect(open).toHaveBeenCalledTimes(1)
  expect((await readTextCached(file)).content).toEqual(original)
  expect((await read()).content[0]?.text).toContain('id=first')
  expect((await edit({ cell_id: 'first', new_source: 'updated' })).isError).toBeFalsy()
  expect((await read()).content[0]?.text).toContain('updated')
  fs.writeFileSync(file, original)
  expect((await read()).content[0]?.text).toContain('first source')
})

it('keeps the UTF-8 BOM on a shorter replacement and truncates the tail', async () => {
  fs.writeFileSync(file, '\ufeff' + original + ' '.repeat(4096))
  await observe()
  const open = vi.spyOn(fsp, 'open')
  expect((await edit({ cell_number: 1, new_source: '文字' })).isError).toBeFalsy()
  expect(open).toHaveBeenCalledOnce()
  expect(content().startsWith('\ufeff')).toBe(true)
  expect(content().length).toBeLessThan(4096)
  expect(JSON.parse(content().slice(1)).cells[1].source).toEqual(['文字'])
})

it('does not recreate a notebook removed immediately before commit', async () => {
  await observe()
  const originalStat = fs.statSync(file)
  vi.spyOn(fsp, 'stat').mockResolvedValueOnce(originalStat).mockImplementationOnce(async () => {
    fs.unlinkSync(file)
    return fs.statSync(file)
  })
  expect((await edit({ cell_id: 'first', new_source: 'x' })).isError).toBe(true)
  expect(fs.existsSync(file)).toBe(false)
})

const withOutputs = (outputs: unknown[]) =>
  fs.writeFileSync(file, JSON.stringify({ cells: [{ ...cells[0], outputs }, cells[1]], nbformat: 4, nbformat_minor: 5, metadata: {} }))

it('shows the pictures of outputs where they stand and the traceback of an error', async () => {
  withOutputs([
    { output_type: 'display_data', data: { 'text/plain': ['<Figure>'], 'image/png': 'iVBO\nRw0K' } },
    { output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: ['\u001b[31mTraceback\u001b[0m', 'line 3'] },
  ])
  const { content: blocks } = await readFile({ file_path: file })
  expect(blocks.map(b => b.type)).toEqual(['text', 'image', 'text'])
  expect(blocks[0]!.text).toMatch(/first source\n\[Output\]\n<Figure>$/)
  expect(blocks[1]).toEqual({ type: 'image', data: 'iVBORw0K', mimeType: 'image/png' })
  expect(blocks[2]!.text).toContain('[Error: ValueError] bad\nTraceback\nline 3\n')
  expect(blocks[2]!.text).toContain('second source')
  expect(await readFile({ file_path: file })).toEqual({ content: blocks })
})

it('names a picture that does not fit in the answer and keeps the text', async () => {
  withOutputs([{ output_type: 'display_data', data: { 'image/png': 'A'.repeat(8000) } }])
  const { content: blocks } = await readFile({ file_path: file }, { resultByteLimit: 4000 })
  expect(blocks.map(b => b.type)).toEqual(['text', 'text', 'text'])
  expect(blocks[1]!.text).toContain('[Image omitted: ')
  expect(blocks[2]!.text).toContain('second source')
})
it('pages by source lines across cells even with a warm cache', async () => {
  const first = { cell_type: 'markdown', id: 'start', source: ('a'.repeat(1000) + '\n').repeat(600) }
  const last = { cell_type: 'markdown', id: 'end', source: 'END_MARKER' }
  fs.writeFileSync(file, JSON.stringify({ cells: [first, last], nbformat: 4, nbformat_minor: 5, metadata: {} }))
  const page = async (offset: number) => (await readFile({ file_path: file, offset, limit: 20 })).content[0]!.text!
  expect(await page(1)).not.toContain('END_MARKER')
  expect(await page(1)).toContain('offset=21')
  expect(await page(601)).toContain('id=end')
  expect(await page(601)).toContain('END_MARKER')
  expect((await readFile({ file_path: file, offset: 602 })).isError).toBe(true)
})

it('continues through one oversized stream until its last character', async () => {
  withOutputs([{ output_type: 'stream', name: 'stdout', text: 'X'.repeat(650000) + 'DONE' }])
  let offset = 1,
    collected = 0
  for (let i = 0; i < 20; i++) {
    const r = await readFile({ file_path: file, offset })
    const text = r.content.map((b) => b.text ?? '').join('')
    expect(text.length).toBeLessThan(497952)
    collected += [...text.matchAll(/^X+/gm)].reduce((sum, match) => sum + match[0].length, 0)
    if (text.includes('DONE')) {
      expect(collected).toBe(650000)
      return
    }
    const next = Number(/offset=(\d+)/.exec(text)?.[1])
    expect(next).toBeGreaterThan(offset)
    offset = next
  }
  throw new Error('Missing notebook tail')
})

it('continues with the next picture when each picture fits on its own', async () => {
  withOutputs(['A', 'B'].map((letter) => ({ output_type: 'display_data', data: { 'image/png': letter.repeat(2600) } })))
  const page = (offset: number) => readFile({ file_path: file, offset }, { resultByteLimit: 4000 })
  const first = await page(1)
  expect(first.content[1]?.data).toBe('A'.repeat(2600))
  expect(first.content.at(-1)?.text).toContain('offset=3')
  const next = await page(3)
  expect(next.content[0]?.text).toContain('id=first')
  expect(next.content[1]?.data).toBe('B'.repeat(2600))
  expect(next.content.at(-1)?.text).toContain('second source')
})
