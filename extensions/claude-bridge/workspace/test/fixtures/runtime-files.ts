import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

type Invoke = (name: string, input: Record<string, unknown>) => Promise<{ result: unknown }>

export async function assertFileTools(root: string, tool: Invoke) {
  const file = path.join(root, 'proof.txt')
  await tool('Write', { file_path: file, content: 'before\n' })
  assert.equal(fs.readFileSync(file, 'utf8'), 'before\n')
  await tool('Edit', { file_path: file, old_string: 'before', new_string: 'after' })
  assert.equal(fs.readFileSync(file, 'utf8'), 'after\n')
  assert.match(JSON.stringify((await tool('Read', { file_path: file })).result), /after/)
  assert.match(JSON.stringify((await tool('Glob', { pattern: '*.txt', path: root })).result), /proof\.txt/)

  // Concurrent replies must stay paired with the caller's requested line.
  const file_path = path.join(root, 'parallel.txt')
  const lines = Array.from({ length: 8 }, (_, i) => `marker-${i}`)
  fs.writeFileSync(file_path, lines.join('\n'))
  await Promise.all(lines.map(async (marker, i) => {
    const { result } = await tool('Read', { file_path, offset: i + 1, limit: 1 })
    assert.deepEqual(JSON.stringify(result).match(/marker-\d+/g), [marker])
  }))

  const notebook_path = path.join(root, 'ячейки.ipynb')
  const cells = ['left', 'right'].map(id => ({ id, cell_type: 'markdown', metadata: {}, source: ['initial'] }))
  const content = JSON.stringify({ cells, metadata: {}, nbformat: 4, nbformat_minor: 5 })
  await tool('Write', { file_path: notebook_path, content })
  const read = async () => JSON.stringify((await tool('Read', { file_path: notebook_path })).result)
  assert.match(await read(), /id=right/)
  const edits = await Promise.all(cells.map(({ id }) =>
    tool('NotebookEdit', { notebook_path, cell_id: id, new_source: 'текст ' + id })))
  for (const edit of edits) assert.match(JSON.stringify(edit.result), /Replaced cell/)
  const updated = await read()
  for (const { id } of cells) assert.ok(updated.includes('текст ' + id))
  const remove = await tool('NotebookEdit', { notebook_path, cell_number: 0, edit_mode: 'delete' })
  assert.match(JSON.stringify(remove.result), /Deleted markdown/)
  const saved = JSON.parse(fs.readFileSync(notebook_path, 'utf8'))
  assert.deepEqual(saved.cells, [{ ...cells[1], source: ['текст right'] }])
  assert.doesNotMatch(await read(), /id=left/)
  return file
}
