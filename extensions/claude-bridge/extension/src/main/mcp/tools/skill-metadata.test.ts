import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SkillMetadata } from './skill-metadata'

let root: string
let file: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-meta-'))
  file = path.join(root, 'SKILL.md')
  await fs.writeFile(file, 'text')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

it('does not read replacement skill content through the async fallback', async () => {
  const io = new SkillMetadata()
  const stat = await io.stat(file, false)
  await fs.rename(file, file + '.old')
  await fs.writeFile(file, 'next')
  await expect(io.readBytes(file, stat)).rejects.toThrow(/changed/)
  await fs.truncate(file, 1024 * 1024)
  await expect(io.readBytes(file, stat)).rejects.toThrow(/changed/)
})

it.skipIf(process.platform !== 'linux')('rejects a symlink replacing a skill even on the async path', async () => {
  const io = new SkillMetadata()
  const stat = await io.stat(file, false)
  await fs.rename(file, file + '.old')
  await fs.symlink(file + '.old', file)
  await expect(io.readBytes(file, stat)).rejects.toMatchObject({ code: 'ELOOP' })
})

it('leaves plugin scans and unknown filesystems on the async path', async () => {
  const io = new SkillMetadata()
  const read = vi.spyOn(fs, 'open')
  const stat = await fs.lstat(file)
  await io.beginBatch()
  expect(io.singleSkill(root)).toBe(false)
  expect(await io.readBytes(file, stat)).toEqual(Buffer.from('text'))
  vi.spyOn(fs, 'statfs').mockRejectedValue(new Error('no statfs'))
  await io.enableLocal(root)
  await io.beginBatch()
  expect(io.singleSkill(root)).toBe(false)
  expect(await io.readBytes(file, stat)).toEqual(Buffer.from('text'))
  expect(read).toHaveBeenCalledTimes(2)
})

it.skipIf(process.platform !== 'linux')('bounds direct reads, rejects replacements and yields after the batch deadline', async () => {
  const io = new SkillMetadata()
  const statfs = fs.statfs
  vi.spyOn(fs, 'statfs').mockImplementation(async target => ({ ...await statfs(target, { bigint: true }), type: 0xef53n }))
  await io.enableLocal(root)
  const read = vi.spyOn(fs, 'open')
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1)
  await io.beginBatch()
  expect(io.singleSkill(root)).toBe(true)
  const stat = await io.stat(file, false)
  expect(await io.readBytes(file, stat)).toEqual(Buffer.from('text'))
  await fs.rename(file, file + '.old')
  await fs.writeFile(file, 'next')
  expect(io.singleSkill(root)).toBe(false)
  await expect(io.readBytes(file, stat)).rejects.toThrow(/changed/)
  await fs.unlink(file)
  await fs.symlink(file + '.old', file)
  await expect(io.readBytes(file, stat)).rejects.toMatchObject({ code: 'ELOOP' })
  expect(read).not.toHaveBeenCalled()
  await fs.unlink(file)
  await fs.writeFile(file, 'x'.repeat(8193))
  expect(await io.readBytes(file, await io.stat(file, false))).toHaveLength(8193)
  clock.mockReturnValue(3)
  // The rename and symlink removal can change ctime on Linux.
  const renamed = file + '.old'
  expect(await io.readBytes(renamed, await io.stat(renamed, false))).toEqual(Buffer.from('text'))
  expect(read).toHaveBeenCalledTimes(2)
})
