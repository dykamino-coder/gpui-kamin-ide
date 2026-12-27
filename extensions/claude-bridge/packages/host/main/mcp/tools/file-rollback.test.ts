import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { editFile, readFile, writeFile } from './file-system'
import { notebookEdit } from './notebook'

let dir: string
const owner = { fileOwner: 'rollback' }
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-rollback-')) })
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})

it.each(['Write', 'Grow', 'Edit', 'NotebookEdit'])('restores both names after an OS write failure in %s', async tool => {
  const notebook = tool === 'NotebookEdit'
  const file = path.join(dir, notebook ? 'a.ipynb' : 'a.txt')
  const alias = path.join(dir, 'alias')
  const old = Buffer.from(notebook ? JSON.stringify({
    nbformat: 4, nbformat_minor: 5, metadata: {},
    cells: [{ id: 'a', cell_type: 'markdown', metadata: {}, source: ['before'.repeat(50)] }],
  }) : 'abcdefghabcdefgh')
  await fs.writeFile(file, old)
  await fs.link(file, alias)
  await readFile({ file_path: file }, owner)
  const ro = await fs.open(alias, 'r')
  const rw = await fs.open(file, 'r+')
  const write = rw.write.bind(rw)
  let calls = 0
  let partial: Buffer | undefined
  let failed = false
  try {
    Object.defineProperty(rw, 'write', {
      value: async (buf: Buffer, off: number, len: number, pos: number) => {
        if (++calls === 1) return write(buf, off, Math.min(2, len), pos)
        if (calls === 2) {
          partial = await fs.readFile(alias)
          try {
            return await ro.write(buf, off, len, pos)
          } catch (err) {
            failed = true
            throw err
          }
        }
        return write(buf, off, len, pos)
      },
    })
    vi.spyOn(fs, 'open').mockResolvedValueOnce(rw)
    const result = notebook
      ? await notebookEdit({ notebook_path: file, cell_id: 'a', new_source: 'after' }, owner)
      : tool === 'Edit'
        ? await editFile({ file_path: file, old_string: 'cdef', new_string: 'WXYZ', replace_all: true }, owner)
        : await writeFile({ file_path: file, content: 'new'.repeat(tool === 'Grow' ? 20 : 3) }, owner)
    expect(failed).toBe(true)
    expect(partial).not.toEqual(old)
    if (tool === 'Grow') expect(partial!.subarray(0, old.length)).toEqual(old)
    expect(result.isError).toBe(true)
    expect(await fs.readFile(file)).toEqual(old)
    expect(await fs.readFile(alias)).toEqual(old)
    expect(result.content[0]?.text).toMatch(/restored|unchanged/)
    expect((await fs.stat(file)).ino).toBe((await fs.stat(alias)).ino)
  } finally {
    await ro.close()
    await rw.close()
  }
})

it('rejects malformed UTF-8 even after Read', async () => {
  const file = path.join(dir, 'bad.txt')
  const old = Buffer.from([97, 98, 99, 195, 40])
  await fs.writeFile(file, old)
  await readFile({ file_path: file }, owner)
  const result = await writeFile({ file_path: file, content: 'clean' }, owner)
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toMatch(/utf8/i)
  expect(await fs.readFile(file)).toEqual(old)
})
