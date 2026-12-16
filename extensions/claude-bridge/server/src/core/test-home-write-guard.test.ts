import fs, { writeFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { expect, test } from 'vitest'
import { installHomeWriteGuard } from '../../../packages/test-support/home-write-guard.mjs'

test('write guard blocks sync, callback, promise, stream and writable-open paths before I/O', async () => {
  // The synthetic operator home is itself inside the outer isolated test home.
  const owner = fs.mkdtempSync(path.join(os.tmpdir(), 'write-guard-'))
  const isolated = path.join(owner, 'isolated')
  fs.mkdirSync(isolated)
  const denied = path.join(owner, '.claude', 'must-not-exist')
  const notices: Error[] = []
  const restore = installHomeWriteGuard(owner, isolated, (error) => notices.push(error))
  try {
    expect(() => writeFileSync(denied, '')).toThrow('blocked real-home write')
    await expect(fsp.writeFile(pathToFileURL(denied), '')).rejects.toThrow('blocked real-home write')
    await new Promise<void>((resolve) =>
      fs.appendFile(Buffer.from(denied), '', (error) => {
        expect(error?.message).toContain('blocked real-home write')
        resolve()
      }),
    )
    expect(() => fs.createWriteStream(denied)).toThrow('blocked real-home write')
    expect(() => fs.openSync(denied, 'r+')).toThrow('blocked real-home write')
    expect(() => fs.readFileSync(denied, { flag: 'w+' })).toThrow('blocked real-home write')
    await expect(fsp.open(denied, fs.constants.O_CREAT | fs.constants.O_WRONLY)).rejects.toThrow(
      'blocked real-home write',
    )
    expect(() => fs.mkdirSync(path.dirname(denied))).toThrow('blocked real-home write')
    const file = path.join(isolated, 'allowed')
    await fsp.writeFile(file, 'fixture')
    expect(() => fs.renameSync(file, denied)).toThrow('blocked real-home write')
    expect(() => fs.copyFileSync(file, denied)).toThrow('blocked real-home write')
    // Sibling prefixes are not descendants of the permitted home.
    expect(() => fs.writeFileSync(isolated + '-sibling', '')).toThrow('blocked real-home write')
    // Another process can change the synthetic owner's home without causing a
    // false positive in this process's interceptor (no local metadata snapshot).
    const external = spawnSync(
      process.execPath,
      ['-e', 'require("node:fs").writeFileSync(process.argv[1], "external")', path.join(owner, 'external')],
      { env: process.env, windowsHide: true },
    )
    expect(external.status).toBe(0)
    expect(fs.readFileSync(path.join(owner, 'external'), 'utf8')).toBe('external')
    expect(fs.readFileSync(file, 'utf8')).toBe('fixture')
    expect(fs.existsSync(path.dirname(denied))).toBe(false)
    expect(notices).toHaveLength(11)
  } finally {
    restore()
    fs.rmSync(owner, { recursive: true, force: true })
  }
})

test('write guard resolves junctions and protects existing operator files from removal', async () => {
  const owner = fs.mkdtempSync(path.join(os.tmpdir(), 'write-guard-links-'))
  const isolated = path.join(owner, 'isolated')
  const profile = path.join(owner, '.codex')
  fs.mkdirSync(isolated)
  fs.mkdirSync(profile)
  const file = path.join(profile, 'fixture')
  fs.writeFileSync(file, 'synthetic')
  const link = path.join(isolated, 'link')
  fs.symlinkSync(profile, link, process.platform === 'win32' ? 'junction' : 'dir')
  const restore = installHomeWriteGuard(owner, isolated)
  try {
    expect(() => fs.writeFileSync(path.join(link, 'new'), '')).toThrow('blocked real-home write')
    await expect(fsp.rm(file)).rejects.toThrow('blocked real-home write')
    expect(() => fs.utimesSync(file, 1, 1)).toThrow('blocked real-home write')
    expect(fs.readFileSync(file, 'utf8')).toBe('synthetic')
    expect(fs.readdirSync(profile)).toEqual(['fixture'])
  } finally {
    restore()
    fs.rmSync(owner, { recursive: true, force: true })
  }
})
