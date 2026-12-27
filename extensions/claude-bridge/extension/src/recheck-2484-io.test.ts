import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readFile, writeFile, editFile } from '@kamin/bridge-host/main/mcp/tools/file-system'

let dir: string, file: string
const me = { fileOwner: 'parent', fileChat: 'tab' }
const read = (args = {}) => readFile({ file_path: file, ...args }, me)
const replace = (content: string, name = file) => writeFile({ file_path: name, content }, me)
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recheck2484-'))
  file = path.join(dir, 'a.txt')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})

it.each([false, true])('short write, then another save through a hard link: %s', async (concurrent) => {
  await fs.writeFile(file, 'abcdefgh')
  const alias = path.join(dir, 'second.txt')
  await fs.link(file, alias)
  expect((await read()).isError).toBeFalsy()
  const rw = await fs.open(file, 'r+'),
    ro = await fs.open(alias, 'r')
  const write = rw.write.bind(rw)
  let n = 0,
    partial = '',
    saved = ''
  try {
    Object.defineProperty(rw, 'write', {
      value: async (buf: Buffer, off: number, len: number, pos: number) => {
        if (++n === 1) return write(buf, off, 2, pos)
        if (n === 2) {
          partial = await fs.readFile(alias, 'utf8')
          if (concurrent) await fs.writeFile(alias, 'USERDATA')
          saved = await fs.readFile(file, 'utf8')
          return ro.write(buf, off, len, pos)
        }
        return write(buf, off, len, pos)
      },
    })
    vi.spyOn(fs, 'open').mockResolvedValueOnce(rw)
    const outcome = await replace('12345678')
    expect(partial).toBe('12cdefgh')
    expect(saved).toBe(concurrent ? 'USERDATA' : '12cdefgh')
    expect(outcome.isError).toBe(true)
    if (concurrent) {
      const message = outcome.content[0]?.text ?? ''
      expect(message).toContain('changed by someone else while writing')
      const recovery = message.split('Original bytes saved at ')[1]!
      expect(await fs.readFile(recovery, 'utf8')).toBe('abcdefgh')
      await fs.unlink(recovery)
      await fs.rmdir(path.dirname(recovery))
    }
    expect(await fs.readFile(alias, 'utf8'), outcome.content[0]?.text).toBe(concurrent ? 'USERDATA' : 'abcdefgh')
  } finally {
    await ro.close()
    await rw.close()
  }
})

it('an exclusive create must not remove an independent save on the same inode after a short write', async () => {
  const open = fs.open.bind(fs)
  let saved = '',
    failed = false
  vi.spyOn(fs, 'open').mockImplementation(async (name, flags, mode) => {
    const h = await open(name, flags, mode)
    if (name === file && flags === 'wx+') {
      const write = h.write.bind(h)
      Object.defineProperty(h, 'write', {
        value: async (buf: Buffer, off: number, len: number, pos: number) => {
          if (!pos) return write(buf, off, 2, pos)
          const ro = await open(file, 'r')
          try {
            await fs.writeFile(file, 'my save')
            saved = await fs.readFile(file, 'utf8')
            await ro.write(buf, off, len, pos)
          } catch (e) {
            failed = true
            throw e
          } finally {
            await ro.close()
          }
        },
      })
    }
    return h
  })
  const outcome = await replace('part')
  expect(outcome.content[0]?.text).toContain('changed by someone else while writing')
  expect([saved, failed, outcome.isError]).toEqual(['my save', true, true])
  expect(await fs.readFile(file, 'utf8').catch((e) => e.code), outcome.content[0]?.text).toBe('my save')
})

it.each(['le', 'be'])('reject UTF-16%s with lone surrogate despite even length', async (endian) => {
  const old = Buffer.from([0xff, 0xfe, 0, 0xd8, 65, 0])
  if (endian === 'be') old.swap16()
  await fs.writeFile(file, old)
  expect((await read()).isError).toBeFalsy()
  expect((await editFile({ file_path: file, old_string: 'A', new_string: 'B' }, me)).isError).toBe(true)
  const outcome = await replace('ok')
  expect([!!outcome.isError, (await fs.readFile(file)).equals(old)]).toEqual([true, true])
})

it('a successful Read through the absolute dot path authorizes the same canonical file', async () => {
  await fs.writeFile(file, 'v1')
  const spelling = dir + path.sep + '.' + path.sep + 'a.txt'
  const page = await read({ file_path: spelling })
  expect(page.content[0]?.text).toContain('v1')
  const outcome = await replace('v2')
  expect([!!outcome.isError, await fs.readFile(file, 'utf8')], outcome.content[0]?.text).toEqual([false, 'v2'])
})

it('an out of bounds warning alone should not unlock a replacement', async () => {
  await fs.writeFile(file, 'only line')
  const page = await read({ offset: 50, limit: 1 })
  expect(page.content[0]?.text).toContain('shorter')
  expect(page.content[0]?.text).not.toContain('only line')
  const outcome = await replace('oops')
  expect([!!outcome.isError, await fs.readFile(file, 'utf8')]).toEqual([true, 'only line'])
})
