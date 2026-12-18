import { testDirectory } from '../../../test-support/test-directory.mts'
import { afterEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SubagentFiles } from './subagent-files'
import { readSubagentMeta } from '../project-sessions/agent-metadata'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function fixture() {
  const dir = await testDirectory(join(tmpdir(), 'subagent-call-'))
  dirs.push(dir)
  const write = (file: string, call: string) =>
    writeFile(join(dir, 'agent-' + file + '.meta.json'), JSON.stringify({ toolUseId: call }))
  return { dir, write, files: new SubagentFiles() }
}

it('rechecks changed metadata and does not keep a negative lookup', async () => {
  const { dir, write, files } = await fixture()
  const find = () => files.resolve(dir, 'toolu_reader', () => true)
  await write('a', 'toolu_reader')
  expect(await find()).toBe('agent-a')
  await write('a', 'toolu_second')
  expect(await find()).toBeNull()
  await write('b', 'toolu_reader')
  expect(await find()).toBe('agent-b')
})

it('skips unchanged unrelated files but retries incomplete metadata while waiting for a call', async () => {
  const { dir, write, files } = await fixture()
  await write('a', 'toolu_other')
  const file = join(dir, 'agent-b.meta.json')
  await writeFile(file, '{')
  const find = () => files.resolve(dir, 'toolu_waiting', () => true)
  expect(await find()).toBeNull()
  const open = vi.spyOn(fsp, 'open')
  try {
    expect(await find()).toBeNull()
    expect(open.mock.calls.map(([path]) => path)).toEqual([file])
    await write('a', 'toolu_waiting')
    expect(await find()).toBe('agent-a')
    expect(files.known('toolu_waiting')).toBe('agent-a')
    files.clear()
    expect(files.known('toolu_waiting')).toBeUndefined()
  } finally {
    open.mockRestore()
  }
})

it('discards in-flight results when a reader closes during discovery', async () => {
  const { dir, write, files } = await fixture()
  await write('a', 'toolu_reader')
  let active = true
  const pending = files.resolve(dir, 'toolu_reader', () => active)
  active = false
  expect(await pending).toBeNull()
  expect(files.known('toolu_reader')).toBeUndefined()
})

it('ignores directories, invalid JSON, oversized and unrelated metadata', async () => {
  const { dir, files } = await fixture()
  await mkdir(join(dir, 'agent-folder.meta.json'))
  await writeFile(join(dir, 'agent-broken.meta.json'), '{')
  const meta = '{"toolUseId":"toolu_reader"}'
  await writeFile(join(dir, 'other.meta.json'), meta)
  const file = join(dir, 'agent-large.meta.json')
  await writeFile(file, meta.padEnd(65537))
  expect(await files.resolve(dir, 'toolu_reader', () => true)).toBeNull()
  await writeFile(file, meta.padEnd(65536))
  expect(await readSubagentMeta(file)).toMatchObject({ toolUseId: 'toolu_reader' })
})
