import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { editFile } from './file-system'
import { encodeText } from '@kamin/bridge-host/main/mcp/tools/text-codec'

vi.mock('@kamin/bridge-host/main/mcp/tools/fs-shared', async original => ({
  ...await original<typeof import('@kamin/bridge-host/main/mcp/tools/fs-shared')>(), MAX_READ_BYTES: 64 * 1024,
}))

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-many-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const edit = (file_path: string, old_string: string, new_string: string) =>
  editFile({ file_path, old_string, new_string, replace_all: true })

it.each(['utf8', 'utf8bom', 'utf16le', 'utf16be'] as const)('limits encoded output before mutation in %s', async encoding => {
  const file = path.join(dir, encoding)
  const raw = encodeText('x'.repeat(17000), encoding)
  fs.writeFileSync(file, raw)
  const result = await edit(file, 'x', '😀')
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toContain('size limit')
  expect(fs.readFileSync(file)).toEqual(raw)
})

it('rejects oversized creation before creating the file', async () => {
  const file = path.join(dir, 'missing')
  expect((await edit(file, '', '😀'.repeat(17000))).isError).toBe(true)
  expect(fs.existsSync(file)).toBe(false)
})

it('allows an exact fit and refuses growth past the cap for one match', async () => {
  const file = path.join(dir, 'full')
  fs.writeFileSync(file, 'x'.repeat(32768))
  expect((await edit(file, 'x', 'yz')).isError).toBeFalsy()
  const full = 'yz'.repeat(32768)
  expect(fs.readFileSync(file, 'utf8')).toBe(full)
  expect((await edit(file, full, full + '!')).isError).toBe(true)
  expect(fs.readFileSync(file, 'utf8')).toBe(full)
})

it.each([
  ['xxa', 'x', 'a', 'aaa'],
  ['aaaaaa', 'aaa', 'bbb', 'bbbbbb'],
  ['aaa!', 'aa', 'ba', 'baa!'],
  ['жa', 'ж', '$&', '$&a'],
  ['xa', 'x', '$&', '$&a'],
  ['“x” ', '"x"', '"z"', '“z” '],
  ['ababa', 'ab', 'Ж', 'ЖЖa'],
  ['x\r\nax\n', 'x', '', 'a\n'],
  ['x\r\ny\r\n', 'x\ny', 'z\n$', 'z\r\n$\r\n'],
])('replaces many %j blocks literally across batches', async (unit, old, replacement, expected) => {
  const file = path.join(dir, 'batch')
  fs.writeFileSync(file, unit.repeat(8000))
  expect((await edit(file, old, replacement)).isError).toBeFalsy()
  expect(fs.readFileSync(file, 'utf8')).toBe(expected.repeat(8000))
})
