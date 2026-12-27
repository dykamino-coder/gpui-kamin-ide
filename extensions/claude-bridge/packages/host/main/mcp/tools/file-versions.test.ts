import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readFile, writeFile, editFile } from './file-system'
import { notebookEdit } from './notebook'

let dir: string
let file: string
const owner = { fileOwner: 'conversation/parent' }
const child = { fileOwner: 'conversation/child' }
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-versions-'))
  file = path.join(dir, 'a.txt')
})
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })
const write = (content: string, context = owner) => writeFile({ file_path: file, content }, context)
const read = () => readFile({ file_path: file }, owner)

it('requires a read in this agent, not a stat or another agent’s read', async () => {
  await fs.writeFile(file, 'one')
  expect((await write('two')).isError).toBe(true)
  await read()
  expect((await write('two', child)).isError).toBe(true)
  const time = (await fs.stat(file)).mtime
  await fs.writeFile(file, 'new')
  await fs.utimes(file, time, time)
  expect((await write('two')).isError).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe('new')
  await read()
  await fs.utimes(file, time, time)
  expect((await write('two')).isError).toBeFalsy()
})

it('allows creation and tracks subsequent successful edits', async () => {
  expect((await write('one')).isError).toBeFalsy()
  await editFile({ file_path: file, old_string: 'one', new_string: 'two' }, owner)
  expect((await write('three')).isError).toBeFalsy()
  await fs.writeFile(file, 'first\nsecond')
  await readFile({ file_path: file, limit: 1 }, owner)
  expect((await write('saved')).isError).toBeFalsy()
})

it('refuses a stale cell number and a changed notebook with stable ids', async () => {
  file += '.ipynb'
  const cells = ['a', 'b'].map(id => ({ id, cell_type: 'markdown', source: [id], metadata: {} }))
  const save = () => fs.writeFile(file, JSON.stringify({ nbformat: 4, nbformat_minor: 5, cells }))
  await save()
  await read()
  cells.reverse()
  await save()
  const remove = { notebook_path: file, edit_mode: 'delete' }
  expect((await notebookEdit({ ...remove, cell_number: 0 }, owner)).isError).toBe(true)
  await read()
  cells[0]!.source = ['changed']
  await save()
  expect((await notebookEdit({ ...remove, cell_id: 'b' }, owner)).isError).toBe(true)
  await read()
  expect((await notebookEdit({ ...remove, cell_id: 'b' }, owner)).isError).toBeFalsy()
})

it('does not grant the rest of a file through a blind Edit or a withheld Read', async () => {
  await fs.writeFile(file, 'part and rest')
  const input = { file_path: file }
  await editFile({ ...input, old_string: 'part', new_string: 'new' }, owner)
  await readFile(input, { ...owner, afterRead: () => {} })
  expect((await write('lost')).isError).toBe(true)
  await read()
  expect((await write('lost', { fileOwner: '' })).isError).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe('new and rest')
})

it('allows a fresh Read even if a chat cannot identify its agent', async () => {
  const unknown = { fileOwner:'chat', fileChat:'chat' }
  const caller = { ...owner,fileChat:'chat' }
  await fs.writeFile(file,'before')
  await readFile({ file_path:file },caller)
  expect((await write('saved',unknown)).isError).toBeFalsy()
  await fs.writeFile(file,'external')
  expect((await write('stale',unknown)).isError).toBe(true)
  await readFile({file_path:file},unknown)
  expect((await write('saved',caller)).isError).toBeFalsy()
  expect((await write('other',{ fileOwner:'elsewhere' })).isError).toBe(true)
})
it.each([40000, 2200000])('uses all bytes behind one ranged line of %i characters', async size => {
  await fs.writeFile(file,'a\n'+'x'.repeat(size))
  const page = {file_path:file,offset:2,limit:1}
  expect((await readFile(page,owner)).isError).toBeFalsy()
  await fs.appendFile(file,'changed')
  expect((await write('stale')).isError).toBe(true)
  await readFile(page,owner)
  expect((await write('saved')).isError).toBeFalsy()
})
it('records a notebook even if the rendered output exceeds a page', async () => {
  file += '.ipynb'
  await fs.writeFile(file, JSON.stringify({nbformat:4, nbformat_minor:5, cells:[{id:'large',cell_type:'markdown',source:'a'.repeat(510000),metadata:{}}]}))
  expect((await read()).isError).toBeFalsy()
  expect((await notebookEdit({notebook_path:file,edit_mode:'delete',cell_id:'large'},owner)).isError).toBeFalsy()
})
it.each([[0,1,0,2],[0x80,97]])('offers an encoding recovery path for byte %i', async (...bytes) => {
  await fs.writeFile(file,Buffer.from(bytes))
  const response=await write('new')
  expect(response.content[0]?.text).toMatch(/convert.*delete/i)
})
